// The period check of an AI reading. A value asked for one financial period must be printed for
// that period: a figure taken from the next column of a statement, or from the sentence about
// another year, passes every other check (it is on the page, in the quoted passage, with the right
// scale) and is still wrong. So for a field with a period, where the figure stands decides:
//
//   1. in a table, the heading of its own column: as the summary-table reader dates the columns
//      (extract/summaryTables.ts), or as the table reader does (pdf/tables.ts) where the column's
//      own heading names that one year and no other period (never in a table of other
//      companies' figures); for a figure in no table the readers build, the heading cells
//      printed over it, however far up its column (on a page stored without its cells, the
//      heading lines above a row of a label and that one figure);
//   2. in a table that prints the period as the row label ("Fiscal 2025 | 11.27 | 11.09 | 2"),
//      the label, where it is nothing but a period and the heading over the column names none;
//   3. in a passage (the quoted lines, with the rest of a sentence they break off), the period
//      named: the only one when the passage gives one figure of the kind asked for, or the one in
//      the same place of the order when it gives one such figure per period ("... was ₹ 5.20 and
//      ₹ 4.10 in Fiscal 2026 and Fiscal 2025, respectively"). Periods are read in every form the
//      page check below reads them ("FY26", "2025-26", "(March 31, 2026)"). A page or note number,
//      a footnote marker or an ordinal is not a figure of the passage;
//   4. a passage that names no period and gives just this one figure, where the cited page names
//      the period.
//
// Anything else fails: a figure that is one of several in its row where no heading could be read
// as a period, a passage that gives more figures than it names periods, or one that speaks of a
// period it does not name ("the previous financial year", "H1 FY26": a part of a year is not the
// year), whatever else it names. A figure of another period that passes is far worse than a right
// figure turned away.

import type { Cell, Line, ParsedPage } from '../types';
import { type Period, periodFromHeader, periodFromKey, periodName } from '../catalog/periods';
import { MONTH_NAMES } from '../util/dates';
import { readTables, type TColumn } from '../pdf/tables';
import { columnPeriods, periodsNamedIn } from '../extract/summaryTables';
import { type CorpusPage, linesOf } from './corpus';
import { type Span, canonicalFigure } from './text';

export interface PeriodCheck {
  ok: boolean;
  text: string;
  /** what settled it: the column heading, the row label, the order of the passage, the passage's only period, the page, or nothing */
  by: 'column' | 'row' | 'order' | 'passage' | 'page' | 'none';
}

const FIGURE = /\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;

interface Place {
  /** index of the line of the page text, and the figure's offsets inside that line */
  line: number;
  from: number;
  to: number;
}

/** Where the figure stands in the quoted passage: every figure of the passage with that value, in reading order. */
export function placesOf(page: Pick<CorpusPage, 'text'>, span: Span, figure: string): Place[] {
  const want = canonicalFigure(figure);
  const quote = page.text.slice(span.start, span.end);
  const out: Place[] = [];
  for (const m of quote.matchAll(FIGURE)) {
    if (canonicalFigure(m[0]) !== want) continue;
    const at = span.start + (m.index ?? 0);
    const before = page.text.slice(0, at);
    const line = before.split('\n').length - 1;
    const from = at - (before.lastIndexOf('\n') + 1);
    out.push({ line, from, to: from + m[0].length });
  }
  return out;
}

/** The first of them. */
export function placeOf(page: Pick<CorpusPage, 'text'>, span: Span, figure: string): Place | null {
  return placesOf(page, span, figure)[0] ?? null;
}

/** Whether a text names the period: its closing date in a printed form, or the financial year by name ("H1 FY26" names a part of it, not the year). */
export function namesPeriod(full: string, p: Period): boolean {
  const text = full.replace(PART_OF_FY, ' ');
  if (periodsNamedIn(text).some((q) => q.key === p.key)) return true;
  const [y, m, d] = p.endDate.split('-').map(Number);
  const month = `${MONTH_NAMES[m - 1].slice(0, 3)}[a-z]*\\.?`;
  const date = new RegExp(`\\b(?:${month}\\s*${d}(?:st|nd|rd|th)?\\s*,?\\s*${y}|${d}(?:st|nd|rd|th)?\\s+${month}\\s*,?\\s*${y}|0?${d}[./-]0?${m}[./-]${y})\\b`, 'i');
  if (date.test(text)) return true;
  if (p.kind !== 'FY') return false;
  const yy = String(y).slice(2);
  return new RegExp(`\\b(?:Fiscal|FY|F\\.Y\\.|Financial Year)\\s*'?(?:${y}|${yy})\\b|\\b${y - 1}\\s*[-–/]\\s*(?:${y}|${yy})\\b`, 'i').test(text);
}

// ---------------------------------------------------------------------------------------------
// The periods a text names, in every form the page check reads
// ---------------------------------------------------------------------------------------------

const MONTHS = MONTH_NAMES.join('|');
const SHORT_MONTHS: Record<string, string> = Object.fromEntries(MONTH_NAMES.map((m) => [m.slice(0, 3).toLowerCase(), m]));
SHORT_MONTHS.sept = 'September';
const MONTH_END = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** "31.03.2026", "31/03/2026", "31-03-2026": day, month and year. */
const NUMERIC_DATE = /\b(\d{1,2})[./-](\d{1,2})[./-]((?:19|20)\d{2})\b/g;
/** "Mar. 31, 2026", "31 Mar 2026": a month cut short, beside a day. */
const SHORT_MONTH = /\b(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\b\.?(?=\s*\d)|(?<=\b\d{1,2}(?:st|nd|rd|th)?\s+)(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\b\.?/gi;
/** "June30, 2026": the day printed against the month. */
const GLUED_DAY = new RegExp(`\\b(${MONTHS})(?=\\d)`, 'gi');
/** "F.Y. 2025-26", "F. Y.26" */
const DOTTED_FY = /\bF\.\s?Y\.?\s*/gi;
/** "FY 25-26", "Fiscal 25-26": a financial year written with two-digit years. */
const SHORT_FY_RANGE = /\b(?:Fiscal|FY|Financial\s+Year)\s*['’]?(\d{2})\s*[-–/]\s*(\d{2})\b/gi;
/** "FY26", "FY'26", "Fiscal 26" */
const SHORT_FY = /\b(?:Fiscal|FY|Financial\s+Year)\s*['’]?(\d{2})\b(?!\s*[-–/]\s*\d)/gi;
/** "2025-26", "2025/26", "2025-2026" with no word before it that says what it is */
const BARE_RANGE = /(?<![\w.,/–-])(?<!\b(?:Fiscals?|FYs?|years?)\s*)((?:19|20)\d{2})\s*[-–/]\s*(\d{2}|(?:19|20)\d{2})(?![\w.,/–-]*\d)/gi;
/** A date with no word before it that says what kind of date it is ("(March 31, 2026)"). */
const BARE_DATE = new RegExp(
  `(?<!(?:\\b(?:as\\s+(?:at|of|on)|ended|ended\\s+on|from|since|between|after|beginning|commencing|starting|dated|and)|[,&])\\s*)\\b(?:(${MONTHS})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*,?\\s*((?:19|20)\\d{2})|(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTHS})\\s*,?\\s*((?:19|20)\\d{2}))\\b`,
  'gi',
);

/** A half, a quarter or some months of a year by its short code ("H1", "Q3", "1H", "9M"), printed before the year or glued to it. */
const PART_CODE = String.raw`(?:[QH][1-4]|[1-4][QH]|(?:[1-9]|1[01])\s?M)(?=[\s\-–'’(]|FY|Fiscal|F\.|(?:19|20)\d{2})`;
/** "the first half of", "second quarter" */
const PART_WORDS = String.raw`(?:first|second|third|fourth|last|1st|2nd|3rd|4th)\s+(?:half|quarter)(?:[\s-]+year)?`;
/** A financial year in any of its short forms: "FY26", "Fiscal 2026", "F.Y. 2025-26", "2025-26". */
const FY_FORM = String.raw`(?:(?:Fiscal|FY|F\.\s?Y\.?|Financial\s+Year)\s*['’]?\s*)?(?:(?:19|20)\d{2}|\d{2})(?:\s*[-–/]\s*(?:(?:19|20)\d{2}|\d{2}))?\b`;
/**
 * A part of a financial year named with the year: "H1 FY26", "Q1 Fiscal 2026", "9M FY 2025-26",
 * "1HFY26", "the first half of Fiscal 2026". It names the part, not the year: a figure printed for
 * it is not the figure of the whole year.
 */
const PART_OF_FY = new RegExp(String.raw`\b(?:${PART_CODE}|${PART_WORDS})\s*[-–]?\s*(?:of\s+)?(?:the\s+)?${FY_FORM}`, 'gi');
const partOfFy = (text: string) => new RegExp(PART_OF_FY.source, 'i').exec(text)?.[0] ?? null;
/** A heading of a part of a year: a part of a financial year, a quarter, a half year, or fewer than twelve months. */
const PART_HEADING = /\bquarters?\b|\bhalf[\s-]?years?\b|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|[1-9]|1[01])\s*[- ]?months?\b/i;
const namesPartOfYear = (text: string) => !!partOfFy(text) || PART_HEADING.test(text);
/** What a part of a financial year is written as for the reader of periods: a word that names no period. */
const PART_MARK = 'part-year';

/**
 * The text with every form of a period the page check reads (namesPeriod) written in a form the
 * reader of periods (periodsNamedIn) reads: "FY26" as "Fiscal 2026", "2024-25" as "Fiscal 2024-25",
 * "31.03.2026" as "March 31, 2026", and a date that closes a month, with no word before it, as "as at"
 * that date. A date that does not close a month is not the end of a period, and is left alone. A part
 * of a financial year ("H1 FY26") is not read as the year: it is left as a word that names no period.
 */
function spellPeriods(text: string): string {
  return text
    .replace(PART_OF_FY, PART_MARK)
    .replace(NUMERIC_DATE, (all, d: string, m: string, y: string) => (+m >= 1 && +m <= 12 && +d >= 1 && +d <= 31 ? `${MONTH_NAMES[+m - 1]} ${+d}, ${y}` : all))
    .replace(SHORT_MONTH, (all: string, a?: string, b?: string) => SHORT_MONTHS[(a ?? b ?? '').toLowerCase()] ?? all)
    .replace(GLUED_DAY, '$1 ')
    .replace(DOTTED_FY, 'Fiscal ')
    .replace(SHORT_FY_RANGE, (_all, a: string, b: string) => `Fiscal 20${a}-${b}`)
    .replace(SHORT_FY, (_all, a: string) => `Fiscal 20${a}`)
    .replace(BARE_RANGE, (all: string, a: string, b: string) => {
      const end = b.length === 2 ? +`${a.slice(0, 2)}${b}` : +b;
      return end === +a + 1 ? `Fiscal ${all}` : all;
    })
    .replace(BARE_DATE, (all: string, m1?: string, d1?: string, _y1?: string, d2?: string, m2?: string) => {
      const month = MONTH_NAMES.findIndex((m) => m.toLowerCase() === (m1 ?? m2 ?? '').toLowerCase());
      const day = +(d1 ?? d2 ?? 0);
      const closes = month >= 0 && (day === MONTH_END[month] || (month === 1 && day === 28));
      return closes ? `as at ${all}` : all;
    });
}

/** The periods a text names, each once, in the order it first names them. */
function periodsIn(text: string): Period[] {
  return periodsNamedIn(spellPeriods(text)).filter((q, i, all) => all.findIndex((x) => x.key === q.key) === i);
}

/** A period spoken of by its place beside another: the passage does not say which one it is. */
const RELATIVE = /\b(?:previous|preceding|prior|last|corresponding|earlier|same)\s+(?:financial\s+|fiscal\s+)?(?:years?|periods?|fiscals?|quarters?|half[\s-]years?)\b/i;
/** Words of a column heading that make it a part of a year, not a whole one. */
const PART_YEAR = /\bmonths?\b|\bquarters?\b|\bhalf[\s-]?years?\b|\b[QH][1-4]\b|\b(?:January|February|April|May|June|July|August|September|October|November|December)\b/i;

/** A date, or a year named with a word that says what it is: "March 31, 2026", "Fiscal 2025", "FY 2024-25", "2024-25". */
const NAMED_DATE =
  /\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2}(?:st|nd|rd|th)?\s*,?\s*(?:19|20)\d{2}\b|\b\d{1,2}(?:st|nd|rd|th)?\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)\s*,?\s*(?:19|20)\d{2}\b|\b(?:Fiscals?|FYs?|Financial Years?|years?|months?|periods?)\s*'?(?:ended\s+)?(?:19|20)\d{2}(?:\s*[-–/]\s*\d{2,4})?\b|\b(?:19|20)\d{2}\s*[-–/]\s*(?:\d{2}|(?:19|20)\d{2})\b|\b\d{1,2}\s*[- ]?months?\b/gi;
/** A date or a year named as a period is not one of the passage's values; in a passage, neither is a bare year. */
const DATE_OR_YEAR = new RegExp(`${NAMED_DATE.source}|\\b(?:19|20)\\d{2}\\b`, 'gi');

const blankDates = (text: string, re: RegExp = DATE_OR_YEAR) => text.replace(re, (m) => ' '.repeat(m.length));

/** A figure is a percentage where "%" or "per cent" follows it. */
const isPercent = (text: string, end: number) => /^\s*(?:%|per\s?cent\b|percent\b)/i.test(text.slice(end, end + 12));

/** A small whole number that ends there: not part of an amount ("418", not the "1" of "1,388.46"). */
const REF_NO = String.raw`\d{1,4}[A-Za-z]?(?![\d,.]*\d)(?:\s*\(\s*[a-z0-9]{1,4}\s*\))*`;
/**
 * A number that points to another place of the document, not a value: "page 418", "pages 12 to 14",
 * "pp. 8-9", "Note 37", "Schedule III", "Regulation 6(1)", "Section 2(76)".
 */
const REFERENCE = new RegExp(
  String.raw`\b(?:pages?|pp\.|notes?|schedules?|annexures?|appendix|appendices|regulations?|sections?|rules?|clauses?|paragraphs?|para\.?|tables?|exhibits?|chapters?|items?)\s*(?:no\.?\s*)?${REF_NO}(?:\s*(?:and|&|to|[-–])\s*${REF_NO})*`,
  'gi',
);
/** A footnote marker printed against a word ("EBITDA(1)"), and an ordinal ("3rd"). */
const MARKER = /(?<=[A-Za-z%*])\(\d{1,2}\)|\b\d{1,3}(?:st|nd|rd|th)\b/g;

/** The figures of a text that are values (not dates, years, references or parts of a code such as "Q3"), of one kind: percentages or not. */
function valuesIn(text: string, percent: boolean): string[] {
  // the number of a numbered paragraph ("2. Our revenue ...") is not a value either
  const t = blankDates(spellPeriods(text))
    .replace(/^(\s*)(\d{1,2}[.)])(?=\s)/gm, (_m, sp: string, n: string) => sp + ' '.repeat(n.length))
    .replace(REFERENCE, (m) => ' '.repeat(m.length))
    .replace(MARKER, (m) => ' '.repeat(m.length));
  const out: string[] = [];
  for (const m of t.matchAll(FIGURE)) {
    const at = m.index ?? 0;
    const end = at + m[0].length;
    if (/[A-Za-z]/.test(t[at - 1] ?? '')) continue;
    if (isPercent(t, end) === percent) out.push(m[0]);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Rows and columns
// ---------------------------------------------------------------------------------------------

/** A token of a row that takes a column without a figure ("-", "Nil", "N.A.", "[●]"). */
const NIL = /^(?:\(?[-–—]\)?|nil|n\.?\s?a\.?|n\/a|n\.?\s?m\.?|\[?[●•]\]?)$/i;
/** A token of a row that is part of a figure printed apart from it: a currency sign, a per cent sign. */
const BESIDE = /^(?:₹|rs\.?|inr|%|\(|\))$/i;
const FIGURE_TOKEN = /^[([₹-]*(?:rs\.?|inr)?[(-]*\d[\d,]*(?:\.\d+)?[)\]%*#^]*$/i;

/**
 * The figures that close a line, after its last word: the row of a table as its text gives it. A
 * column without a figure ("Nil", "-", "[●]") is one of them; a currency sign or a per cent sign
 * printed apart from its figure is not, and neither is a date or a year in the row's label.
 */
function trailingFigures(line: string): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  // a year alone is left as it is: it may be a count printed without a comma
  const tokens = [...blankDates(line, NAMED_DATE).matchAll(/\S+/g)];
  for (let i = tokens.length - 1; i >= 0; i--) {
    const t = tokens[i][0];
    if (BESIDE.test(t)) continue;
    if (!FIGURE_TOKEN.test(t) && !NIL.test(t)) break;
    out.unshift({ from: tokens[i].index ?? 0, to: (tokens[i].index ?? 0) + t.length });
  }
  return out;
}

/** A cell that holds a figure and nothing else, and a cell that says a figure is not given. */
const FIGURE_CELL = /^[([]?\s*(?:₹|Rs\.?|INR)?\s*[(-]?\s*\d[\d,]*(?:\.\d+)?\s*[)\]]?\s*%?[*#^]*$/i;
const isValueCell = (c: Cell) => FIGURE_CELL.test(c.text.trim()) || NIL.test(c.text.trim());
const wordsIn = (text: string) => (text.match(/[A-Za-z]{2,}/g) ?? []).length;
const endsSentence = (line: string) => /[.!?:;]\s*$/.test(line);
const prosey = (line: string) => wordsIn(line) >= 5;

/** The cell of the line the figure stands in. */
function cellAt(ln: Line, at: Place): Cell | null {
  let off = 0;
  for (const c of ln.cells) {
    if (at.from >= off && at.from < off + c.text.length) return c;
    off += c.text.length + 1;
  }
  return null;
}

/**
 * The heading cells printed over a cell: the words of the lines above whose cells stand over it,
 * read upwards past the other figures of its column, however many, up to a sentence (one that runs
 * across it from the label column, one that ends over it, or a line of running text beside it), a
 * gap, or a line with nothing over it once a heading was read. A heading of several words printed
 * on one line over the column ("For the year ended March 31, 2025") is a heading, not a sentence.
 */
function headingOver(lines: Line[], ln: Line, cell: Cell, cols: { x0: number; x1: number }[] = []): string | null {
  const over = (c: Cell) => c.x0 < cell.x1 + 2 && c.x1 > cell.x0 - 2;
  // the label column: the words of the figure's row left of it; without them, anything well left of the figure
  const labels = ln.cells.filter((c) => c.x1 <= cell.x0 && /[A-Za-z]{2,}/.test(c.text));
  const labelEnd = labels.length ? Math.max(...labels.map((c) => c.x1)) : cell.x0 - 40;
  const above = lines.filter((l) => l.y > ln.y + 0.5).sort((a, b) => a.y - b.y);
  const parts: string[] = [];
  let lastY = ln.y;
  for (const l of above) {
    if (l.y - lastY > Math.max(3 * l.h, 30)) break;
    lastY = l.y;
    const cells = l.cells.filter(over);
    // a sentence: one that runs from the label column across this one, or one that ends over it
    if (cells.some((c) => (c.x0 < labelEnd && prosey(c.text)) || /[a-z][.!?]\s*$/.test(c.text))) break;
    // a line of running text beside the column: the table ends above it
    if (!cells.length && /[a-z][.!?]\s*$/.test(l.text) && prosey(l.text)) break;
    if (!cells.length || cells.every(isValueCell)) {
      if (parts.length) break;
      continue;
    }
    parts.unshift(cells.map((c) => partOver(c, l, cols, cell) ?? c.text).join(' '));
    if (parts.length >= 4) break;
  }
  return parts.length ? parts.join(' ') : null;
}

/**
 * Of a heading cell printed across several columns of a table that is nothing but one period for
 * each of them, in order ("September 30, 2026 September 30, 2025": two headings the text layer ran
 * together), the period over the figure's cell. Null for any other cell: one with a word that is
 * not part of a period ("Fiscal 2026 vs Fiscal 2025"), one that names more or fewer periods than
 * the columns it stands over, or one that shares a column with another cell of its line.
 */
function partOver(c: Cell, l: Line, cols: { x0: number; x1: number }[], cell: Cell): string | null {
  const spans = (k: { x0: number; x1: number }, x: Cell) => k.x0 < x.x1 + 2 && k.x1 > x.x0 - 2;
  const spanned = cols.filter((k) => spans(k, c));
  if (spanned.length < 2) return null;
  if (l.cells.some((o) => o !== c && spanned.some((k) => spans(k, o)))) return null;
  const spelled = spellPeriods(c.text);
  const pieces = spelled.match(/.*?(?:19|20)\d{2}(?:\s*[-–/]\s*\d{2,4})?(?!\d)/g) ?? [];
  if (pieces.length !== spanned.length || /[A-Za-z0-9]/.test(spelled.slice(pieces.join('').length))) return null;
  if (!pieces.every(periodOnly)) return null;
  const k = spanned.findIndex((x) => x.x0 < cell.x1 + 0.5 && x.x1 > cell.x0 - 0.5);
  return k >= 0 ? pieces[k].trim() : null;
}

/** The years a heading names: a year, the year a financial year written as a range ends in, the year of a date. */
function yearsIn(text: string): Set<number> {
  const out = new Set<number>();
  const rest = spellPeriods(text).replace(/\b((?:19|20)\d{2})\s*[-–/]\s*(\d{2}|(?:19|20)\d{2})\b/g, (_m, a: string, b: string) => {
    out.add(b.length === 2 ? +`${a.slice(0, 2)}${b}` : +b);
    return ' ';
  });
  for (const m of rest.matchAll(/\b(?:19|20)\d{2}\b/g)) out.add(+m[0]);
  return out;
}

/**
 * The period the table reader gave a column, where the column's own heading names that one year
 * and no other period, and reads as that period. A period the reader took from the table above
 * (by the place of the column, under a heading in words), from a heading that names two years, or
 * from a dated note printed over the column is not. The heading cells printed over the figure, where
 * they name a year or a period, must say the same: the reader can give a column half of a heading
 * printed across two ("Fiscal 2026 vs Fiscal 2025").
 */
function ownHeadingPeriod(col: TColumn | undefined, printed: string | null): Period | null {
  const p = col?.period;
  if (!p) return null;
  const fits = (text: string) => {
    const years = yearsIn(text);
    return years.size === 1 && years.has(+p.endDate.slice(0, 4)) && periodsIn(text).every((q) => q.key === p.key);
  };
  if (!fits(col.header) || periodFromHeader(col.header)?.key !== p.key) return null;
  if (printed && (yearsIn(printed).size || periodsIn(printed).length) && !fits(printed)) return null;
  return p;
}

interface Column {
  period: Period | null;
  /** how many columns of figures the table has */
  columns: number;
  /** the periods a heading over a figure in no table names, where it names more than one */
  several?: Period[];
  /** a part of a year the heading over a figure in no table names ("H1 FY26"), which is no period the check can place */
  part?: string;
  /** read from the text alone (a page stored without its cells): the period can turn the figure away, never settle it */
  textOnly?: boolean;
}

/**
 * The heading over a figure alone in its row, on a page stored without its cells: the lines above,
 * past the other rows of figures and the labels that name no period, that name a period, up to a
 * sentence, a gap, or the next row of figures above them. Without the cells it cannot be told which
 * column a heading stands over, or whether the line is a row of a table at all (the end of a line of
 * running text looks the same), so it is taken only where the row has one figure, and only to turn
 * the figure away: a heading that names another period than the one asked for.
 */
function headingAboveText(page: CorpusPage, at: Place): Column | null {
  const textLines = page.text.split('\n');
  const boxes = page.boxes && page.boxes.length === textLines.length ? page.boxes : null;
  const named: Period[] = [];
  let lastY = boxes?.[at.line]?.[1] ?? null;
  let headed = false;
  for (let i = at.line - 1; i >= 0; i--) {
    const t = textLines[i];
    const b = boxes?.[i];
    if (b && lastY !== null && b[1] - lastY > Math.max(3 * b[3], 30)) break;
    if (b) lastY = b[1];
    if (/[a-z][.!?]\s*$/.test(t)) break;
    if (trailingFigures(t).some((f) => /\d/.test(t.slice(f.from, f.to)))) {
      if (headed) break;
      continue;
    }
    const part = partOfFy(t);
    if (part) return { period: null, columns: 1, part };
    const q = periodsIn(t);
    if (!q.length) continue;
    headed = true;
    for (const x of q) if (!named.some((y) => y.key === x.key)) named.push(x);
  }
  if (named.length === 1) return { period: named[0], columns: 1, textOnly: true };
  if (named.length > 1) return { period: null, columns: 1, several: named };
  return null;
}

/** The period of the column the figure stands in, where it stands in a table the readers can date, or under a heading. */
function columnOf(page: CorpusPage, lines: Line[] | null, at: Place, figure: string): Column | null {
  if (!lines) {
    // a page stored without its cells: the heading above a row of a label and this one figure
    const lineText = page.text.split('\n')[at.line] ?? '';
    const row = trailingFigures(lineText);
    const alone = row.length === 1 && at.from >= row[0].from && at.from < row[0].to && /[A-Za-z]{2,}/.test(lineText.slice(0, row[0].from));
    return alone ? headingAboveText(page, at) : null;
  }
  const ln = lines[at.line];
  if (!ln) return null;
  const cell = cellAt(ln, at);
  if (!cell) return null;
  const want = canonicalFigure(figure);
  const pp: ParsedPage = { pageNo: page.page, printedPage: null, width: page.width ?? Math.max(...lines.map((l) => l.x1)), height: 0, lines, text: page.text, source: 'text' };
  for (const t of readTables(pp)) {
    for (const row of t.rows) {
      if (ln.y < row.y - 1 || ln.y > row.yTop + 1) continue;
      const k = row.values.findIndex((v) => !!v && v.x0 < cell.x1 + 0.5 && v.x1 > cell.x0 - 0.5 && [...v.text.matchAll(FIGURE)].some((m) => canonicalFigure(m[0]) === want));
      if (k < 0) continue;
      const cp = columnPeriods(pp, t);
      const printed = headingOver(lines, ln, cell, t.columns);
      // the summary-table reader's period; or else the table reader's, where the column's own
      // heading names it (not a period taken from the table above, from a heading that names two
      // years, or from a dated note over the column), and never in a table of other companies
      let period = ('unread' in cp ? null : cp.periods[k]) ?? ('unread' in cp && cp.peers ? null : ownHeadingPeriod(t.columns[k], printed));
      // a column headed by a part of a year ("H1 FY26", "Q1 Fiscal 2026") is not the column of the whole year
      if (period?.kind === 'FY' && [t.columns[k]?.header ?? '', printed ?? ''].some(namesPartOfYear)) period = null;
      return { period, columns: t.columns.length };
    }
  }
  // in no table the readers build (a single column of figures, or a row whose other columns are
  // not figures yet): the heading printed over the figure, where it stands in a cell of its own
  // beside the label of its row
  if (!FIGURE_CELL.test(cell.text.trim()) || !ln.cells.some((c) => c.x1 <= cell.x0 && /[A-Za-z]{2,}/.test(c.text))) return null;
  const heading = headingOver(lines, ln, cell);
  const part = heading ? partOfFy(heading) : null;
  if (part) return { period: null, columns: 1, part };
  const named = heading ? periodsIn(heading) : [];
  if (named.length === 1) return { period: named[0], columns: 1 };
  if (named.length > 1) return { period: null, columns: 1, several: named };
  return null;
}

/** A row label that is a period and nothing else: "Fiscal 2025", "March 31, 2025", "FY 2024-25", "As at March 31, 2025". */
const LABEL_WORDS = /\b(?:as\s+(?:at|of|on)|for\s+the|financial|fiscal|years?|ended|on|the|FY)\b/gi;
const periodOnly = (label: string) => periodsIn(label).length === 1 && !blankDates(spellPeriods(label)).replace(LABEL_WORDS, ' ').replace(/[^A-Za-z]+/g, '');

/**
 * The period a row's label names, where the label is that period and nothing else and the heading
 * over the figure's column names no period and no part of a year: the tables of earnings per share
 * and return on net worth in "Basis for Offer Price" print one year per row.
 */
function rowLabelPeriod(page: CorpusPage, lines: Line[] | null, at: Place, lineText: string, row: { from: number }[]): Period | null {
  const label = lineText.slice(0, row[0].from);
  if (!periodOnly(label)) return null;
  const named = periodsIn(label);
  const datesColumns = (text: string) => periodsIn(text).length > 0 || PART_YEAR.test(text);
  const ln = lines?.[at.line];
  const cell = ln ? cellAt(ln, at) : null;
  if (lines && ln && cell) {
    const heading = headingOver(lines, ln, cell);
    if (heading && datesColumns(heading)) return null;
  } else {
    // from the text alone: the lines above, past the other rows labelled by a period, up to the sentence that introduces the table
    const textLines = page.text.split('\n');
    for (let i = at.line - 1; i >= 0 && i >= at.line - 8; i--) {
      const t = textLines[i];
      if (endsSentence(t)) break;
      const r = trailingFigures(t);
      if (r.length && periodOnly(t.slice(0, r[0].from))) continue;
      if (datesColumns(t)) return null;
    }
  }
  return named[0];
}

// ---------------------------------------------------------------------------------------------
// The passage
// ---------------------------------------------------------------------------------------------


/**
 * The quoted passage, widened to whole lines, and on to the rest of a sentence the quote breaks
 * off: back to the line it starts on (where the quote starts in the middle of it, on a line that
 * follows a line of running text without a full stop) and on to the line it ends on.
 */
function passageOf(text: string, span: Span): string {
  const lines = text.split('\n');
  const lineOf = (pos: number) => text.slice(0, pos).split('\n').length - 1;
  let first = lineOf(span.start);
  let last = lineOf(Math.max(span.start, span.end - 1));
  for (let n = 0; n < 3 && first > 0; n++) {
    const prev = lines[first - 1];
    if (!/^\s*(?:[a-z₹(,;–-]|Rs\b|\d)/.test(lines[first]) || !prosey(prev) || endsSentence(prev)) break;
    first--;
  }
  for (let n = 0; n < 3 && last < lines.length - 1; n++) {
    if (!prosey(lines[last]) || endsSentence(lines[last])) break;
    last++;
  }
  return lines.slice(first, last + 1).join('\n');
}

/**
 * Check that the figure of a reading is printed for the period asked for. `span` is the quoted
 * passage on the page, `figure` the figure as printed.
 */
export function checkPeriod(page: CorpusPage, span: Span, figure: string, periodKey: string): PeriodCheck | null {
  const p = periodFromKey(periodKey);
  if (!p) return null;
  const asked = periodName(p.key);
  const places = placesOf(page, span, figure);
  const at = places[0];
  if (!at) return { ok: false, by: 'none', text: `The figure ${figure} could not be placed on the page, so its period (${asked}) could not be checked` };

  // 1. the heading of its column. A row can print the same amount for two periods: the value is
  // printed for the period asked for when one of them stands in that period's column.
  const lines = linesOf(page);
  const columns = places.map((x) => columnOf(page, lines, x, figure));
  const col = columns[0];
  const dated = columns.flatMap((c) => (c?.period && !c.textOnly ? [c.period] : []));
  if (dated.some((q) => q.key === p.key)) return { ok: true, by: 'column', text: `Period: the figure stands in the column for ${asked}` };
  if (dated.length) return { ok: false, by: 'column', text: `Period: the figure stands in the column for ${periodName(dated[0].key)}, not ${asked}` };
  const split = columns.find((c) => c?.several)?.several;
  if (split) return { ok: false, by: 'none', text: `Period: the heading over the figure names ${split.length} periods (${split.map((q) => periodName(q.key)).join(', ')}) and does not say which it is for (${asked} was asked for)` };
  const part = columns.find((c) => c?.part)?.part;
  if (part) return { ok: false, by: 'none', text: `Period: the heading over the figure names a part of a year ("${part}"), not a period the check can place (${asked} was asked for)` };
  // the heading above a figure on a page stored without its cells: it can only turn the figure away
  const above = columns.find((c) => c?.textOnly && c.period && c.period.key !== p.key)?.period;
  if (above) return { ok: false, by: 'column', text: `Period: the heading above the figure names ${periodName(above.key)}, not ${asked}` };

  const lineText = page.text.split('\n')[at.line] ?? '';
  const row = trailingFigures(lineText);
  const inRow = row.findIndex((f) => at.from >= f.from && at.from < f.to);
  const severalInRow = (col ? col.columns : inRow >= 0 ? row.length : 0) >= 2;

  if (severalInRow) {
    // 2. the row's label, where it is a period
    const label = inRow >= 0 ? rowLabelPeriod(page, lines, at, lineText, row) : null;
    if (label) {
      return label.key === p.key
        ? { ok: true, by: 'row', text: `Period: the figure stands in the row for ${asked}` }
        : { ok: false, by: 'row', text: `Period: the figure stands in the row for ${periodName(label.key)}, not ${asked}` };
    }
    return { ok: false, by: 'none', text: `Period: the figure is one of several in its row, and the heading of its column could not be read as a period (${asked} was asked for)` };
  }

  // 3. the periods the passage names
  const passage = passageOf(page.text, span);
  const named = periodsIn(passage);
  const lineStart = page.text.split('\n').slice(0, at.line).join('\n').length + (at.line ? 1 : 0);
  const percent = isPercent(page.text, lineStart + at.to);
  const values = valuesIn(passage, percent);
  const want = canonicalFigure(figure);
  const mine = values.flatMap((v, i) => (canonicalFigure(v) === want ? [i] : []));
  const count = (n: number) => `${n} ${percent ? (n === 1 ? 'percentage' : 'percentages') : n === 1 ? 'figure' : 'figures'}`;
  if (!mine.length) return { ok: false, by: 'none', text: `Period: the figure ${figure} could not be told apart from the dates and years of the passage (${asked} was asked for)` };
  // a period spoken of by its place ("the previous financial year"), or a part of a year ("H1 FY26"),
  // is one more period the passage gives figures for, and it cannot be placed: a figure of it would
  // pass for the period the passage names
  const unplaced = RELATIVE.exec(passage)?.[0] ?? partOfFy(passage);
  if (unplaced) {
    const names = named.length ? `names ${named.length === 1 ? periodName(named[0].key) : `${named.length} periods (${named.map((q) => periodName(q.key)).join(', ')})`} and ` : 'names no period but ';
    return { ok: false, by: 'none', text: `Period: the passage ${names}speaks of "${unplaced}", so it does not say which period the figure is for (${asked} was asked for)` };
  }
  if (named.length === 1 && values.length === 1) {
    return named[0].key === p.key
      ? { ok: true, by: 'passage', text: `Period: the passage is about ${periodName(named[0].key)}` }
      : { ok: false, by: 'passage', text: `Period: the passage names ${periodName(named[0].key)}, not ${asked}` };
  }
  if (named.length > 1 && values.length === named.length) {
    // as many values as periods, in the same order
    const mineFor = mine.find((i) => named[i].key === p.key);
    return mineFor !== undefined
      ? { ok: true, by: 'order', text: `Period: the passage gives ${count(named.length)} for ${named.map((q) => periodName(q.key)).join(', ')}, in that order; this one is for ${asked}` }
      : { ok: false, by: 'order', text: `Period: by the order of the passage the figure is for ${periodName(named[mine[0]].key)}, not ${asked}` };
  }
  if (named.length) {
    return {
      ok: false,
      by: 'none',
      text: `Period: the passage names ${named.length === 1 ? periodName(named[0].key) : `${named.length} periods (${named.map((q) => periodName(q.key)).join(', ')})`} and gives ${count(values.length)}, so it does not say which period the figure is for (${asked} was asked for)`,
    };
  }
  if (values.length > 1) return { ok: false, by: 'none', text: `Period: the passage gives ${count(values.length)} and names no period (${asked} was asked for)` };

  // 4. the one figure of a passage that names no period: the page must name the period
  return namesPeriod(page.text, p)
    ? { ok: true, by: 'page', text: `Period: the cited page names ${asked}` }
    : { ok: false, by: 'page', text: `Period: the cited page does not name ${asked}` };
}

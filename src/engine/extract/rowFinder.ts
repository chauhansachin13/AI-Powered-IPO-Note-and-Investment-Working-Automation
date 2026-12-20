// A second way to the figures of the statements, for the ones the statement readers left blank. Most of
// such blanks are printed on a row with its usual name, only not where or how those readers look: in
// another chapter, under a heading laid out otherwise. This reader looks at every row of the document.
//
// Two ideas from published work carry it: row names are compared after normalising them, whatever table
// they stand in (flexible table interpretation, arXiv 2105.11879), and a figure is trusted for being
// repeated, since an offer document prints its main figures on several pages. It only fills blanks:
//   - a row that contradicts a year already read is not used at all;
//   - a figure two pages print, or whose row agrees with the years already read, is used;
//   - a figure seen once is given with low confidence, for a person to confirm;
//   - where two figures are printed equally often, none is used.

import type { Cell, Line, ParsedPage, Unit } from '../types';
import { fieldDef } from '../catalog/fields';
import { detectScale, isNumberToken, parseNumber, SCALE_EXP, shiftDecimal, type MoneyScale } from '../util/numbers';
import { add, lineBox, type ExtractContext } from './common';

interface RowName {
  key: string;
  /** the normalised name of the row */
  is: RegExp;
  /** words that make it another measure */
  not?: RegExp;
  /** a name often, but not always, given to the same figure */
  near?: RegExp;
}

/** measures whose own names hold the words below */
const OWN_NAME = new Set(['val.ronw', 'val.navPerShare', 'fin.epsBasic']);
const MEASURE = /\b(?:margin|growth|percent|per|ratio|adjusted|segment|attributable|discontinu\w+|comprehensive|deferred)\b/;
const ROWS: RowName[] = [
  { key: 'fin.revenue', is: /^(?:total )?(?:revenue|income) from operations?$/ },
  { key: 'fin.totalIncome', is: /^total income$/ },
  { key: 'fin.otherIncome', is: /^other income$/ },
  { key: 'fin.financeCost', is: /^finance costs?$/ },
  { key: 'fin.depreciation', is: /^depreciation(?: and)? amorti[sz]ation(?: expenses?)?$/ },
  { key: 'fin.totalExpenses', is: /^total (?:expenses?|expenditure)$/ },
  { key: 'fin.pbt', is: /\b(?:profit|loss)\b.*\bbefore\b.*\btax/, not: /\b(?:exceptional|extraordinary|share|ebit\w*|operating|depreciation|interest|working)\b/ },
  { key: 'fin.pat', is: /^(?:net )?(?:profit|loss)(?: loss| profit)? (?:after tax(?:es)?|for the (?:period|year|financial year)(?: (?:period|year))?)$/ },
  { key: 'fin.totalAssets', is: /^total assets$/ },
  { key: 'fin.currentAssets', is: /^total current assets$/ },
  { key: 'fin.nonCurrentAssets', is: /^total non current assets$/ },
  { key: 'fin.totalEquity', near: /net worth/, is: /^(?:total equity|net worth|total (?:share ?holders|shareholders) funds?)$/ },
  { key: 'fin.totalEquityAndLiabilities', is: /^total equity(?: and)? liabilities$/ },
  { key: 'fin.cfo', is: /^net cash\b.*\boperati(?:ng|on|ons)\b/, not: /\b(?:before|invest\w*|financ\w*)\b/ },
  { key: 'fin.cfi', is: /^net cash\b.*\binvest(?:ing|ment)\b/, not: /\b(?:before|operat\w*|financ\w*)\b/ },
  { key: 'fin.cff', is: /^net cash\b.*\bfinanc(?:ing|e)\b/, not: /\b(?:before|operat\w*|invest\w*)\b/ },
  { key: 'val.navPerShare', is: /^(?:net assets? value|nav)(?: nav)?(?: per (?:equity )?shares?)(?: (?:rs|inr|in|basic|nav))*$/ },
  { key: 'fin.epsBasic', is: /^(?:basic(?: (?:and )?diluted)? )?(?:earnings? per (?:equity )?shares?|eps)(?: eps)?(?: basic)?(?: (?:and )?diluted)?(?: (?:rs|inr|in))*$/, not: /^(?:earnings? per (?:equity )?shares?|eps)(?: eps)? diluted/ },
  { key: 'val.ronw', is: /^(?:return on (?:average )?net ?worth|ronw)(?: percent)?$/ },
];

const PARTS_OF_CASH = [
  { key: 'fin.cfo', is: /\boperati(?:ng|ons?)\b.*\(\s*A\s*\)\s*$/i },
  { key: 'fin.cfi', is: /\binvesting\b.*\(\s*B\s*\)\s*$/i },
  { key: 'fin.cff', is: /\bfinancing\b.*\(\s*C\s*\)\s*$/i },
];

/** A row's name without its numbering, notes, brackets and the words that only say which statement it is of. */
export function rowName(label: string): string {
  return label
    .toLowerCase()
    .replace(/%/g, ' percent ')
    .replace(/\bcashflow/g, 'cash flow')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, (m) => (/\bloss\b/.test(m) ? ' loss ' : ' '))
    .replace(/[’']/g, '')
    .replace(/[^a-z ]/g, ' ')
    .replace(/\b(?:restated|consolidated|standalone|our|i{1,3}|iv|vi{0,3}|ix|x|xi{1,3}|a|b|c|d|note|notes|no)\b/g, ' ')
    .replace(/\band (?=amorti)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export const ROW_LOCATOR = 'Row found by its name';
const DASH = /^[-–—]$/;
const isFigure = (t: string) => isNumberToken(t.trim()) || /^\(?-?\s*\d[\d,]*(?:\.\d+)?\)?\s?%?$/.test(t.trim());
const centre = (c: Cell) => (c.x0 + c.x1) / 2;
/** where a piece of a cell's text stands on the line */
const at = (c: Cell, from: number, to: number) => c.x0 + ((c.x1 - c.x0) * (from + to)) / 2 / Math.max(1, c.text.length);
const MONTH = /\b(?:january|february|march|april|may|june|july|august|september|october|november|december|months?|half|quarter)\b/gi;
/** how far above a row its column headings may stand */
const HEAD_LINES = 45;

/** The financial year to 31 March of each figure of a row, from the headings above it; null where one is not sure. */
export function yearsOver(lines: Line[], row: number, figures: Cell[], up = HEAD_LINES): (number | null)[] | null {
  const centres = figures.map(centre);
  const nearest = (x: number) => centres.reduce((b, c, j) => (Math.abs(c - x) < Math.abs(centres[b] - x) ? j : b), 0);
  const years: Set<number>[] = figures.map(() => new Set());
  const months: Set<string>[] = figures.map(() => new Set());
  let head = -1;
  for (let h = row - 1; h >= 0 && h > row - up; h--) {
    const l = lines[h];
    // another row of figures: above the headings it belongs to the table before
    if (l.cells.filter((c) => isFigure(c.text) && /[,.]/.test(c.text)).length >= 2) {
      if (head >= 0) break;
      continue;
    }
    if (l.text.length > 160) continue;
    // with every column's year known, a line of running text above the headings adds none
    if (head >= 0 && l.cells.length === 1 && l.text.length > 60 && years.every((y) => y.size === 1)) continue;
    const found = l.cells.flatMap((c) => [...c.text.matchAll(/\b(20[12]\d)(?:\s?[-–/]\s?(\d{2}|20\d\d))?\b/g)].map((m) => ({ c, m })));
    if (head >= 0 && !found.length && h < head - 5) break;
    if (found.length && (head >= 0 || found.length >= 2 || figures.length === 1 || l.text.length < 60)) {
      head = h;
      for (const { c, m } of found) years[nearest(at(c, m.index, m.index + m[0].length))].add(Number(m[1]) + (m[2] ? 1 : 0));
    }
    if (head >= 0 || h > row - 14) for (const c of l.cells) for (const m of c.text.matchAll(MONTH)) months[nearest(at(c, m.index, m.index + m[0].length))].add(m[0].toLowerCase());
  }
  if (head < 0 || years.some((y) => y.size !== 1)) return null;
  const year = years.map((y) => [...y][0]);
  // a part-year column ("three months ended June 30, 2025") is not read; beside it the full year stands alone
  const part = months.map((m) => [...m].some((x) => x !== 'march'));
  return year.map((y, j) => {
    const twice = year.filter((x, n) => x === y && !part[n]).length > 1;
    return part[j] || (twice && !months[j].has('march')) ? null : y;
  });
}

/** The unit named nearest above a row; "a net worth of at least ₹ 1 crore" in a sentence is an amount, not a unit. */
function nearestScale(above: string): MoneyScale | null {
  for (const l of above.split('\n').reverse()) {
    const s = detectScale(l.replace(/(?:₹|\brs\.?|\binr\b)?\s*\d[\d,.]*\s*(?:crores?|cr\.?|lakhs?|lacs?|millions?|mn|billions?|thousands?)\b\.?/gi, ' '));
    if (s) return s;
  }
  return null;
}

interface Seen {
  value: number;
  precision: number;
  page: ParsedPage;
  line: Line;
  raw: string;
  /** the other years of the same row */
  row: Map<number, number>;
  /** the name is near the field's, not the same thing by definition: never sure by repetition alone */
  near: boolean;
}

const same = (a: number, b: number, precision: number) => Math.abs(a - b) <= Math.max(precision * 1.01, Math.abs(a) * 2e-4);

/** Every figure the document prints on a row of one of the names, by field and financial year. */
export function findRows(pages: ParsedPage[], fallback: MoneyScale | null): Map<string, Map<number, Seen[]>> {
  const out = new Map<string, Map<number, Seen[]>>();
  for (const [pi, page] of pages.entries()) {
    // figures there are of the market, of other companies, or of a project
    if (/INDUSTRY|GROUP COMPAN|OBJECTS OF|PROCEDURE|SUBSIDIAR|DIVIDEND/i.test(page.section ?? '')) continue;
    page.lines.forEach((line, i) => {
      const first = line.cells.findIndex((c, j) => j > 0 && (DASH.test(c.text.trim()) || (isFigure(c.text) && /[,.%]/.test(c.text))));
      if (first < 1) return;
      const figures = line.cells.slice(first);
      if (!figures.every((c) => isFigure(c.text) || DASH.test(c.text.trim())) || figures.filter((c) => isFigure(c.text)).length < 2) return;
      let label = line.cells.slice(0, first).map((c) => c.text).join(' ');
      // "Net cash flow from (39.66) (16.29)" / "Operating activities": the name goes on under the figures
      const under = page.lines[i + 1];
      if (/^\W*net cash\b.*\b(?:from|in|by)\W*$/i.test(label) && under && /^\W*(?:operating|investing|financing)\s+activities\b[^\d]{0,12}$/i.test(under.text.trim())) label = `${label} ${under.text.trim()}`;
      const name = rowName(label);
      // the bare "Total" that closes the assets, right above the heading of the other side
      // or right under the current assets, where the assets come last
      const closesAssets = name === 'total' && (/^equity\s*(?:and|&)\s*liabilities\b/i.test(page.lines[i + 1]?.text.trim() ?? '') || /^total current assets\b/i.test(page.lines[i - 1]?.text.trim() ?? ''));
      // "Cash generated from/(used in) operations (A)": the letter marks the total of its part of the statement
      const part = /^cash\b/.test(name) && !/\bbefore\b/.test(name) ? PARTS_OF_CASH.find((x) => x.is.test(label)) : undefined;
      const rule = part ? ROWS.find((r) => r.key === part.key) : closesAssets ? ROWS.find((r) => r.key === 'fin.totalAssets') : ROWS.find((r) => r.is.test(name) && !r.not?.test(name) && (OWN_NAME.has(r.key) || !MEASURE.test(name)));
      if (!rule) return;
      // the cash of the operations before the tax paid, which the next line takes off, is not their total
      if (rule.key === 'fin.cfo' && page.lines.slice(i + 1, i + 3).some((l) => /\btax(?:es)?\b.{0,20}\bpaid\b/i.test(l.text))) return;
      const unit: Unit = fieldDef(rule.key).unit;
      // a table that runs onto the page without its headings: they are on the page before
      const before = pages[pi - 1];
      const runsOn = i < 25 && before?.pageNo === page.pageNo - 1 && before.section === page.section && !page.lines.slice(0, i).some((l) => /\b20[12]\d\b/.test(l.text));
      const years = yearsOver(page.lines, i, figures) ?? (runsOn ? yearsOver([...before.lines, ...page.lines], before.lines.length + i, figures, 110) : null);
      if (!years) return;
      const above = (runsOn ? [...before.lines, ...page.lines.slice(0, i)] : page.lines.slice(Math.max(0, i - 60), i)).map((l) => l.text).join('\n');
      const scale = unit === 'INR' ? nearestScale(above) ?? fallback : null;
      if (unit === 'INR' && !scale) return;
      const exp = scale ? SCALE_EXP[scale] : 0;
      const row = new Map<number, number>();
      const seen: [number, Seen][] = [];
      figures.forEach((c, j) => {
        const y = years[j];
        const n = parseNumber(c.text);
        if (y === null || !n.value) return;
        const value = shiftDecimal(n.value, exp);
        if (row.has(y)) return;
        row.set(y, value);
        seen.push([y, { value, precision: shiftDecimal(1, exp - (/\.(\d+)/.exec(c.text)?.[1].length ?? 0)), page, line, raw: c.text.trim(), row, near: !!rule.near?.test(name) }]);
      });
      const of = out.get(rule.key) ?? new Map<number, Seen[]>();
      for (const [y, s] of seen) of.set(y, [...(of.get(y) ?? []), s]);
      out.set(rule.key, of);
    });
  }
  return out;
}

/** Fills the blanks of the statement figures for the financial years the document's other figures are of. */
export function fillFromRows(ctx: ExtractContext, scale: MoneyScale | null): void {
  const have = new Map<string, number[]>();
  for (const c of ctx.out) if (c.period && typeof c.value === 'number') have.set(`${c.fieldKey}@${c.period}`, [...(have.get(`${c.fieldKey}@${c.period}`) ?? []), c.value]);
  const found = findRows(ctx.parsed.pages, scale);
  // the years the document reports: those already read, else the three latest most rows print
  const read = new Set(ctx.out.flatMap((c) => (c.fieldKey.startsWith('fin.') && /^FY\d{4}$/.test(c.period ?? '') ? [Number(c.period!.slice(2))] : [])));
  const printed = new Map<number, number>();
  for (const of of found.values()) for (const [y, s] of of) printed.set(y, (printed.get(y) ?? 0) + s.length);
  const often = [...printed].filter(([, n]) => n >= 5).map(([y]) => y).sort((a, b) => b - a).slice(0, 3);
  const years = read.size >= 3 ? read : new Set([...read, ...often]);

  // the size of the company, from what is already read: a figure many times it was read in a wrong unit,
  // and a main line that is a sliver of it is of a subsidiary or a project
  const size = Math.max(0, ...['fin.revenue', 'fin.totalAssets', 'fin.totalIncome'].flatMap((k) => [...years].flatMap((y) => have.get(`${k}@FY${y}`) ?? [])));
  const MAIN = new Set(['fin.revenue', 'fin.totalIncome', 'fin.totalExpenses', 'fin.totalAssets', 'fin.totalEquityAndLiabilities']);
  const fits = (key: string, v: number) => size === 0 || fieldDef(key).unit !== 'INR' || (Math.abs(v) <= size * 25 && (!MAIN.has(key) || Math.abs(v) >= size / 100));

  for (const [key, of] of found) {
    for (const [year, all] of of) {
      if (!years.has(year) || have.has(`${key}@FY${year}`)) continue;
      // what a row says of the years already read: one contradiction, and the row is of something else
      const says = (s: Seen) => [...s.row].flatMap(([y, v]) => (y === year ? [] : (have.get(`${key}@FY${y}`) ?? []).map((h) => same(h, v, s.precision))));
      const good = all.filter((s) => fits(key, s.value) && !says(s).includes(false));
      const groups: Seen[][] = [];
      for (const s of good) {
        const g = groups.find((x) => same(x[0].value, s.value, Math.max(s.precision, x[0].precision)));
        if (g) g.push(s);
        else groups.push([s]);
      }
      const pages = (g: Seen[]) => new Set(g.map((s) => s.page.pageNo)).size;
      const known = (g: Seen[]) => g.some((s) => says(s).includes(true));
      groups.sort((a, b) => Number(known(b)) - Number(known(a)) || pages(b) - pages(a));
      const [best, next] = groups;
      if (!best || (next && known(next) === known(best) && pages(next) * 2 > pages(best))) continue;
      // (a document may print a ratio worked out two ways: there, agreeing on one year is not enough)
      const sure = (known(best) && fieldDef(key).unit === 'INR') || (pages(best) >= 2 && !best.every((s) => s.near));
      // the most precise printing, on the first page that gives it
      const s = [...best].sort((a, b) => a.precision - b.precision || a.page.pageNo - b.page.pageNo)[0];
      add(ctx, key, s.value, {
        period: `FY${year}`,
        raw: s.raw,
        page: s.page,
        excerpt: s.line.text,
        bbox: lineBox([s.line]),
        locator: ROW_LOCATOR,
        confidence: sure ? 0.9 : 0.6,
        method: 'table',
        precision: s.precision,
        notes: [known(best) ? 'The same row agrees with the other years already read' : pages(best) >= 2 ? `The same figure is printed on ${pages(best)} pages` : 'Printed once: to be confirmed on the page'],
      });
    }
  }
}

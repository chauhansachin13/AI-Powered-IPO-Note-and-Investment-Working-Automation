// Table reader for text PDFs and OCR output.
// Finds blocks of lines with right-aligned numeric columns, reconstructs row labels
// (including wrapped labels), reads the column headers above and maps them to periods.

import type { Cell, Doubt, Line, ParsedPage } from '../types';
import { detectScale, MoneyScale, parseNumber, ParsedNumber } from '../util/numbers';
import { periodFromHeader, periodName, Period } from '../catalog/periods';
import { printedDates, type PrintedDate } from '../util/dates';
import { matchLabel, LabelSpec, norm } from '../util/text';

export interface TCell {
  text: string;
  parsed: ParsedNumber;
  x0: number;
  x1: number;
  y: number;
  /** what the table's headings give to doubt this figure (see markColumnDoubts) */
  doubts?: Doubt[];
}

export interface TRow {
  label: string;
  group: string | null; // nearest heading above inside the table ("Expenses", "Current assets")
  values: (TCell | null)[];
  extra: Cell[]; // non-numeric cells inside the numeric zone (units, notes)
  y: number;
  yTop: number;
  x0: number;
  x1: number;
}

export interface TColumn {
  right: number;
  /** Right edges of nil markers ("-") printed in the middle of the column rather than at its right. */
  alts?: number[];
  x0: number;
  x1: number;
  header: string;
  /** the heading words printed over this column alone (not the ones spanning several columns) */
  own?: string;
  period: Period | null;
}

export interface Table {
  page: number;
  printedPage: string | null;
  caption: string;
  /** the few lines above the header block (where a statement title usually sits) */
  context: string[];
  scale: MoneyScale | null;
  /** where the scale was read: the table's heading or caption, the top of its page, or an earlier table (set by the statement reader) */
  scaleFrom?: 'header' | 'page-top' | 'carried';
  /** what the page gives to doubt every figure of the table (a reader sets it) */
  doubts?: Doubt[];
  columns: TColumn[];
  rows: TRow[];
  headerText: string;
  bbox: [number, number, number, number];
}

/**
 * "(iii) Trade payables", "i) Borrowings", "2. Revenue", "a. Inventories": a numbered item starts,
 * not a wrapped label. A letter with a full stop needs a space after it, so "e.g." is not an item.
 */
export const LIST_MARKER = /^(?:\(?(?:[ivx]{1,5}|[a-h]|\d{1,2})\)\s*|(?:[ivx]{1,5}|\d{1,2})\.\s*|[a-h]\.\s+)(?=\S)/i;

export interface ReadOptions {
  minNumericCols?: number; // a line needs this many numeric cells to count as a data row
  columnTol?: number; // points
}

const YEARISH = /^(?:fiscal\s*|fy\s*'?)?(19|20)\d{2}[#*^]*$/i;

/**
 * The headings of the columns that hold no figures: the row labels ("Particulars") and the note
 * references ("Note", "Note No."). A statement may print them on the line of the years.
 */
const STUB_HEADING = /^(?:particulars?|description|notes?(?:\s+nos?\.?)?|(?:sr|sl|s)\.?\s*no\.?|schedule)$/i;

/**
 * How the words of a column heading begin: "As at", "For the", "ended", "Year", "Period", a month
 * of any name ("July 31, 2026" beside the years of the other columns), a day ("31 March"), or the
 * length of a part-year period ("three months", over "period ended" and "June 30, 2026").
 */
const HEADING_WORDS =
  /^(as at|as on|as of|for the|ended|year|period|quarter|half[\s-]?year|january|february|march|april|may\b|june|july|august|september|october|november|december|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)[\s-]*months?\b|\d{1,2},?)/i;

/**
 * A line made only of year tokens ("2026 2025 2024") is a column header, not data. So is a line of
 * two or more years beside the headings of the label and note columns ("Particulars Note 2026 2026
 * 2025 2024", under a line of "As at 30th June," headings): read as data, it would be a one-row
 * table of its own, and the statement below it would lose the years of its columns. And so is a
 * line of years beside the words of another column's heading ("three months 2026 2025 2024",
 * "July 31, 2026 2026 2025 2024").
 */
export function isYearHeaderLine(line: Line): boolean {
  const cells = line.cells.map((c) => c.text.trim()).filter(Boolean);
  if (!cells.length) return false;
  const years = cells.filter((t) => YEARISH.test(t));
  const words = cells.filter((t) => !YEARISH.test(t));
  return years.length >= 1 && words.every((w) => HEADING_WORDS.test(w) || w.length < 3 || (years.length >= 2 && STUB_HEADING.test(w)));
}

function numericCellsOf(line: Line, labelMaxX: number | null): Cell[] {
  return line.cells.filter((c) => {
    if (labelMaxX !== null && c.x1 < labelMaxX) return false;
    const p = parseNumber(c.text);
    return p.value !== null || p.isDash || p.isNA;
  });
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Cluster x positions; returns cluster centres sorted ascending with support counts. */
function cluster(xs: number[], tol: number): { c: number; n: number; min: number; max: number }[] {
  const s = [...xs].sort((a, b) => a - b);
  const out: { c: number; n: number; min: number; max: number; sum: number }[] = [];
  for (const x of s) {
    const last = out[out.length - 1];
    if (last && x - last.max <= tol) {
      last.n++;
      last.sum += x;
      last.max = x;
      last.c = last.sum / last.n;
    } else out.push({ c: x, n: 1, min: x, max: x, sum: x });
  }
  return out.map(({ c, n, min, max }) => ({ c, n, min, max }));
}

/**
 * Read all tables on a page. A data line is a line whose leftmost numeric cell starts
 * right of a label, or a line made only of numbers (a wrapped label sits above it).
 */
export function readTables(page: ParsedPage, opts: ReadOptions = {}): Table[] {
  const minCols = opts.minNumericCols ?? 2;
  const tol = opts.columnTol ?? 7;
  const lines = page.lines;
  // 1. data lines
  const isData = lines.map((ln) => {
    if (isYearHeaderLine(ln)) return false;
    const nums = numericCellsOf(ln, null);
    if (nums.length < minCols) return false;
    // ignore prose lines that happen to contain numbers: require numbers to make up the right part
    const lastText = [...ln.cells].reverse().find((c) => !numericCellsOf({ ...ln, cells: [c] }, null).length);
    const firstNum = nums[0];
    if (lastText && lastText.x0 > firstNum.x1 + 2 && ln.cells.length > nums.length + 2) {
      // text after numbers (e.g. units column) is allowed only if short
      const trailingText = ln.cells.filter((c) => c.x0 > firstNum.x1 && !nums.includes(c));
      if (trailingText.some((c) => c.text.length > 25)) return false;
    }
    return true;
  });
  // 2. segment into blocks of nearby data lines
  const spacing = median(
    lines
      .slice(1)
      .map((ln, i) => lines[i].y - ln.y)
      .filter((d) => d > 0 && d < 40),
  ) || 11;
  const blocks: number[][] = [];
  let cur: number[] = [];
  let lastDataIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (!isData[i]) continue;
    if (cur.length && lastDataIdx >= 0) {
      const gapY = lines[lastDataIdx].y - lines[i].y;
      const between = i - lastDataIdx - 1;
      if ((gapY > spacing * 4.2 && !wrappedLabelRun(lines, lastDataIdx, i, spacing)) || between > 6) {
        blocks.push(cur);
        cur = [];
      }
    }
    cur.push(i);
    lastDataIdx = i;
  }
  if (cur.length) blocks.push(cur);

  const tables: Table[] = [];
  for (const block of blocks) {
    const t = buildTable(page, block, tol, spacing, isData);
    if (!t) continue;
    // a block without readable headers inherits periods from the previous table on the page
    const prev = tables[tables.length - 1];
    if (prev && t.columns.every((c) => !c.period)) {
      for (const c of t.columns) {
        const match = prev.columns.find((pc) => Math.abs(pc.right - c.right) <= tol * 1.5);
        if (match) {
          c.period = match.period;
          if (!c.header) c.header = match.header;
        }
      }
      if (!t.scale) {
        t.scale = prev.scale;
        t.scaleFrom = prev.scaleFrom;
      }
    }
    tables.push(t);
  }
  for (const t of tables) markColumnDoubts(t);
  return tables;
}

/** True when a printed date is the end of the period: its month and year, and its day where printed. */
function endsPeriod(d: PrintedDate, p: Period): boolean {
  const [y, m, day] = p.endDate.split('-').map(Number);
  return d.year === y && d.month === m && (d.day === null || d.day === day);
}

/**
 * A figure filed under a period that its column's own heading does not support:
 * 1. the heading prints dates (a range counts as its end), and none has the month and year of the end
 *    of the period;
 * 2. another column of the table is filed under the same period, its heading prints exactly one
 *    date, the period's end, and a different figure in the row, while this column's heading does
 *    not print that date.
 * Each doubted figure gets the doubt in TCell.doubts; the readers that file it under the period pass
 * it on.
 */
export function markColumnDoubts(t: Table): void {
  const dates = t.columns.map((c) => printedDates(c.own ?? ''));
  t.columns.forEach((col, ci) => {
    const p = col.period;
    if (!p) return;
    const name = periodName(p.key);
    const ends = dates[ci].filter((d) => !d.startsRange);
    const sameMonth = (d: PrintedDate) => d.year === +p.endDate.slice(0, 4) && d.month === +p.endDate.slice(5, 7);
    const misdated = ends.length && !ends.some(sameMonth) ? ends[ends.length - 1] : null;
    const twins = misdated
      ? []
      : t.columns
          .map((c, cj) => ({ c, cj }))
          .filter(({ c, cj }) => cj !== ci && c.period?.key === p.key && dates[cj].length === 1 && endsPeriod(dates[cj][0], p) && !dates[ci].some((d) => d.year === dates[cj][0].year && d.month === dates[cj][0].month));
    for (const r of t.rows) {
      const cell = r.values[ci];
      if (!cell || cell.parsed.value === null) continue;
      if (misdated) {
        cell.doubts = [{ rule: 'column-vs-period', text: `It was read from a column headed ${misdated.raw}, which is not the end of ${name}` }];
        continue;
      }
      const other = twins.find(({ cj }) => {
        const v = r.values[cj];
        return v && v.parsed.value !== null && v.parsed.value !== cell.parsed.value;
      });
      if (other)
        cell.doubts = [
          {
            rule: 'column-vs-period',
            text: `It was read from a column filed under ${name} whose heading does not print ${dates[other.cj][0].raw}, while the column headed ${dates[other.cj][0].raw} prints another figure (${r.values[other.cj]!.text})`,
          },
        ];
    }
  });
}

/**
 * The lines between two figure lines are the wrapped label of the row above when they sit in the
 * label column, left of that row's first figure, with ordinary line spacing ("Cash flows from
 * 64,268.90 ..." then "operating activities", "before changes in", "following assets and",
 * "liabilities"). Those lines are part of the table, not the gap before the next one.
 */
function wrappedLabelRun(lines: Line[], from: number, to: number, spacing: number): boolean {
  const figures = numericCellsOf(lines[from], null);
  if (!figures.length) return false;
  const labelRight = Math.min(...figures.map((c) => c.x0)) - 2;
  for (let k = from + 1; k <= to; k++) {
    if (lines[k - 1].y - lines[k].y > spacing * 1.8) return false;
    if (k === to) break;
    const ln = lines[k];
    if (isYearHeaderLine(ln) || numericCellsOf(ln, null).length || ln.x1 > labelRight) return false;
  }
  return true;
}

/**
 * Header text read as one run over several columns ("September 30, 2026 September 30, 2025" over two
 * columns): split after each year when there is exactly one year per column, else null.
 */
function splitByYear(text: string, n: number): string[] | null {
  const parts = text.match(/.*?\b(?:19|20)\d{2}\b\)?/g);
  if (!parts || parts.length !== n) return null;
  const rest = text.slice(parts.join('').length).trim();
  const out = parts.map((x) => x.trim());
  if (rest) out[n - 1] = `${out[n - 1]} ${rest}`;
  return out;
}

/** A list marker printed in a column of its own, with no bracket or full stop: "a", "2", "iv", "B". */
const BARE_MARKER = /^(?:[ivx]{1,5}|[a-z]|\d{1,2})$/i;

/**
 * A line that begins with such a marker in a cell of its own, followed by its words ("a" |
 * "Inventories", "2" | "CURRENT ASSETS"): a list item, as "(a) Inventories" is. Read as plain words,
 * the letter would make the line look like the lower-case continuation of the label above it.
 */
function markerLed(cells: Cell[]): boolean {
  return cells.length >= 2 && BARE_MARKER.test(cells[0].text.trim()) && /[A-Za-z]{3}/.test(cells[1].text);
}

/** A row's reference to a note or an annexure: "Note 18", "Refer Note 4", "Annexure - E". */
const NOTE_REF = /^(?:Refer\s+)?(?:Notes?|Annexures?|Schedules?)\s*(?:No\.?)?\s*[-–—:]?\s*(?:\d{1,2}(?:\.\d{1,2})?|[A-Z]{1,3}|[IVX]{1,6})$/i;

/** A label that stops on a joining word or mark ("Net cash flow generated/(used) in") goes on to the next line. */
const OPEN_ENDED = /(?:[,(/\-]|\b(?:and|of|the|from|for|to|in|by|with|on|or|at))$/i;

/**
 * A line of column headings with no year on it ("Particulars Notes ended September ended September
 * ended March 31, ended March 31,"): as long as a line of prose, and made of heading words alone.
 */
function onlyHeadingWords(ln: Line): boolean {
  const left = ln.text.replace(/\b(?:particulars?|notes?|no|as|at|on|for|the|ended|ending|and|year|period|quarter|half|fiscal|financial|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)|months?|january|february|march|april|may|june|july|august|september|october|november|december)\b/gi, '');
  return ln.cells.length >= 3 && !/[A-Za-z]/.test(left);
}

/** The heading of the first block of a cash flow statement, with its letter or number. */
const CASH_FLOW_HEADING = /^(?:\(?[A-Z\d]{1,3}[.)]\s*)?cash\s+flows?\s+(?:from|used\s+in)\s+(?:\/?\(?used\s+in\)?\s+)?operating\s+activit(?:y|ies)\s*:$/i;

function buildTable(page: ParsedPage, block: number[], tol: number, spacing: number, dataFlags?: boolean[]): Table | null {
  const lines = page.lines;
  const first = block[0];
  const last = block[block.length - 1];
  // column clustering on right edges of numeric cells
  const rights: number[] = [];
  for (const i of block) for (const c of numericCellsOf(lines[i], null)) rights.push(c.x1);
  const clusters = cluster(rights, tol).filter((k) => k.n >= Math.max(1, Math.ceil(block.length * 0.15)));
  if (!clusters.length) return null;
  // Remove clusters that are really label-zone numbers (e.g. "S. No." column) - leftmost cluster
  // whose cells are short integers at the far left of the page.
  let cols = clusters;
  const leftMost = cols[0];
  const leftCells = block.flatMap((i) => numericCellsOf(lines[i], null).filter((c) => Math.abs(c.x1 - leftMost.c) <= tol));
  const pageLeft = Math.min(...block.map((i) => lines[i].x0));
  if (cols.length > 1 && leftCells.every((c) => /^\d{1,3}\.?$/.test(c.text)) && leftMost.c - pageLeft < 40) {
    cols = cols.slice(1);
  }
  // A nil marker ("-") printed in the middle of a column whose figures are right-aligned forms a
  // cluster of its own a little left of the figures. A cluster made only of nil markers, next to a
  // cluster of figures on its right that never shares a row with it, is that same column.
  const cellsAt = (k: { c: number }) => block.flatMap((i) => numericCellsOf(lines[i], null).filter((c) => Math.abs(c.x1 - k.c) <= tol).map((c) => ({ i, c })));
  const isNil = (c: Cell) => {
    const p = parseNumber(c.text);
    return p.isDash || p.isNA;
  };
  const merged = cols.map((k) => ({ ...k, alts: [] as number[] }));
  for (let ki = 0; ki < merged.length - 1; ) {
    const k = merged[ki];
    const next = merged[ki + 1];
    const cells = cellsAt(k);
    const nextCells = cellsAt(next);
    const sameRow = nextCells.some((x) => cells.some((y) => y.i === x.i));
    if (cells.length && cells.every((x) => isNil(x.c)) && nextCells.some((x) => !isNil(x.c)) && next.c - k.c <= 60 && !sameRow) {
      next.alts.push(k.c, ...k.alts);
      merged.splice(ki, 1);
    } else ki++;
  }
  cols = merged;
  const columns: TColumn[] = merged.map((k) => ({ right: k.c, ...(k.alts.length ? { alts: k.alts } : {}), x0: Infinity, x1: -Infinity, header: '', period: null }));
  const zoneLeft = () => Math.min(...columns.map((c) => c.x0));

  // assign cells
  const rows: TRow[] = [];
  let group: string | null = null;
  let pendingLabel: { text: string; y: number; x0: number; item: boolean }[] = [];
  // for a row whose label began on a line just above its figures: how far above that line was
  const labelAbove = new Map<TRow, number>();
  // y of the last line that went into the previous row's label (its own line or a wrapped line)
  let prevLabelY = Infinity;
  const startIdx = Math.max(0, first);
  for (let i = startIdx; i <= last; i++) {
    const ln = lines[i];
    const nums = numericCellsOf(ln, null);
    const assigned: (TCell | null)[] = columns.map(() => null);
    const used = new Set<Cell>();
    for (const c of nums) {
      let best = -1;
      let bestD = Infinity;
      columns.forEach((col, ci) => {
        const d = Math.min(Math.abs(c.x1 - col.right), ...(col.alts ?? []).map((a) => Math.abs(c.x1 - a)));
        if (d < bestD) {
          bestD = d;
          best = ci;
        }
      });
      if (best >= 0 && bestD <= tol * 1.6 && !assigned[best]) {
        assigned[best] = { text: c.text, parsed: parseNumber(c.text), x0: c.x0, x1: c.x1, y: c.y };
        used.add(c);
        columns[best].x0 = Math.min(columns[best].x0, c.x0);
        columns[best].x1 = Math.max(columns[best].x1, c.x1);
      }
    }
    const hasValues = assigned.some((v) => v);
    const firstColX = Math.min(...nums.filter((c) => used.has(c)).map((c) => c.x0), Infinity);
    // a reference in a column of its own before the figures ("Note 18", "Annexure - E") is no part of the label
    const labelCells = ln.cells.filter((c, k) => !(k > 0 && hasValues && NOTE_REF.test(c.text.trim())) && !used.has(c) && c.x1 <= (Number.isFinite(firstColX) ? firstColX + 1 : Infinity));
    const extra = ln.cells.filter((c) => !used.has(c) && !labelCells.includes(c));
    const labelText = labelCells.map((c) => c.text).join(' ').trim();
    // a numbered or lettered item, its marker printed with the words or in a column of its own
    const item = LIST_MARKER.test(labelText) || markerLed(labelCells);
    if (!hasValues || !isDataLike(ln, used)) {
      // a line whose figures are all nil, printed out of line with the columns ("VI Exceptional items - -"),
      // is a row with nothing to read, not the first half of the label below it
      const figs = nums.filter((c) => !(c === ln.cells[0] && /^\d{1,2}\.?$/.test(c.text.trim())));
      if (figs.length >= 2 && figs.every(isNil)) continue;
      // label-only line inside the block
      if (labelText) {
        const prev = rows[rows.length - 1];
        // a label wrapped around its figures, half above and half below them ("Return on Capital"
        // / figures / "Employed (%)"): the row's label began on a line just above its figures, and
        // this line sits as close below them, much closer than the next row's figures. A heading
        // after a row whose label stands on the line of its figures is never taken for its end.
        let nextValueY: number | null = null;
        for (let j = i + 1; j <= last; j++)
          if (numericCellsOf(lines[j], null).length) {
            nextValueY = lines[j].y;
            break;
          }
        const below = prev ? prev.y - ln.y : Infinity;
        const above = prev ? labelAbove.get(prev) : undefined;
        const hugsRowAbove =
          above !== undefined && nextValueY !== null && below > 0 && Math.abs(above - below) <= 2 && below <= spacing * 0.75 && below * 2 <= ln.y - nextValueY;
        const looksContinuation =
          prev &&
          pendingLabel.length === 0 &&
          (/^[a-z(]/.test(labelText) || OPEN_ENDED.test(prev.label.trim()) || hugsRowAbove) &&
          !item &&
          prevLabelY - ln.y < spacing * 1.6;
        if (looksContinuation) {
          prev.label = `${prev.label} ${labelText}`.trim();
          prevLabelY = ln.y;
        } else {
          pendingLabel.push({ text: labelText, y: ln.y, x0: ln.x0, item });
        }
      }
      continue;
    }
    let label = labelText;
    // the distance to the line the label began on, when it began just above the figures
    let begunAbove: number | undefined;
    if (pendingLabel.length) {
      // pending lines directly above belong to this row if they are close; otherwise they are a heading
      let close = pendingLabel.filter((p) => p.y - ln.y < spacing * (pendingLabel.length + 1.2));
      const heading = pendingLabel.filter((p) => !close.includes(p));
      // a numbered item among the close lines starts this row; numbered lines above it are headings
      // ("(iii) Trade payables" over "(a) total outstanding dues of small" over the figures)
      const lastItem = close.map((p) => p.item).lastIndexOf(true);
      if (lastItem > 0) {
        heading.push(...close.slice(0, lastItem));
        close = close.slice(lastItem);
      }
      if (heading.length) group = heading.map((h) => h.text).join(' ');
      if (!label && close.length) {
        label = close.map((p) => p.text).join(' ');
        begunAbove = close[close.length - 1].y - ln.y;
      } else if (close.length && label) {
        // a close pending line above a labelled row: either a heading or the first half of the label
        const joined = close.map((p) => p.text).join(' ');
        if (/[,(\-]$|\b(and|of|the|from|for|to|in)$/i.test(joined) || (/^[a-z]/.test(label) && !item)) {
          label = `${joined} ${label}`;
          begunAbove = close[close.length - 1].y - ln.y;
        } else group = joined;
      }
      pendingLabel = [];
    }
    rows.push({
      // letter-spaced capitals ("T O T A L") read as the word they spell
      label: label.replace(/\s+/g, ' ').trim().replace(/\b(?:[A-Z] ){2,}[A-Z]\b/g, (m) => m.replace(/ /g, '')),
      group,
      values: assigned,
      extra,
      y: ln.y,
      yTop: ln.y + ln.h,
      x0: ln.x0,
      x1: ln.x1,
    });
    if (begunAbove !== undefined) labelAbove.set(rows[rows.length - 1], begunAbove);
    prevLabelY = ln.y;
  }
  if (!rows.length) return null;
  // The last row's label may wrap onto lines after the block's last figures
  // ("Net cash flow from" / "operating activities (A)").
  {
    const lastRow = rows[rows.length - 1];
    for (let i = last + 1; i < lines.length && i <= last + 3; i++) {
      const ln = lines[i];
      const t = ln.text.trim();
      if (numericCellsOf(ln, null).length || !(/^[a-z(]/.test(t) || OPEN_ENDED.test(lastRow.label.trim())) || LIST_MARKER.test(t) || markerLed(ln.cells) || prevLabelY - ln.y >= spacing * 1.6) break;
      if (ln.x0 > lastRow.x0 + 60) break; // not in the label column
      lastRow.label = `${lastRow.label} ${t}`.replace(/\s+/g, ' ').trim();
      prevLabelY = ln.y;
    }
  }
  for (const col of columns) {
    if (!Number.isFinite(col.x0)) {
      col.x0 = col.right - 30;
      col.x1 = col.right;
    }
  }

  // header lines above the first data row (stop at another table's data lines)
  const headerLines: Line[] = [];
  const topY = lines[first].y;
  const figuresLeft = zoneLeft();
  for (let i = first - 1; i >= 0 && headerLines.length < 9; i--) {
    const ln = lines[i];
    if (ln.y - topY > spacing * 9) break;
    if (dataFlags && dataFlags[i]) break;
    const words = ln.text.split(/\s+/).length;
    const wide = ln.x1 - ln.x0 > page.width * 0.72;
    const proseWords = (ln.text.match(/\b[a-z]{2,}\b/g) ?? []).length;
    // the sentence that introduces a table ("... are set out below:") is not a column header
    // (a cash flow statement's first heading, "A. Cash flow from operating activities:", is one too, and
    // the column headings stand above it)
    if (ln.cells.length === 1 && proseWords >= 3 && /[a-z)]\s*:$/.test(ln.text.trim()) && !CASH_FLOW_HEADING.test(ln.text.trim())) break;
    // nor is the last line of that sentence when it ends in a list of dates ("... and for the
    // financial years ended" / "March 31, 2026, March 31, 2025 and March 31, 2024:"): one run of
    // text that starts in the label column, names years and ends in a colon. Read as a heading,
    // its dates would be taken for the date of the column under them. (A line without a year is
    // left alone: a statement's first group heading, "Cash flow from operating activities:",
    // stands between the column headings and the first row.)
    if (ln.cells.length === 1 && words >= 4 && /:$/.test(ln.text.trim()) && /\b(?:19|20)\d{2}\b/.test(ln.text) && ln.x0 < figuresLeft - 40) break;
    // prose paragraph; one that names years is still prose when it is a single run of text
    if (wide && words > 14 && !onlyHeadingWords(ln) && (!/\b(19|20)\d{2}\b/.test(ln.text) || ln.cells.length === 1)) break;
    headerLines.push(ln);
  }
  headerLines.reverse();
  const left = zoneLeft();
  const headings = (slackLeft: number, slackRight: number) => {
  const own: string[][] = columns.map(() => []);
  const span: string[][] = columns.map(() => []);
  for (const hl of headerLines) {
    const cells = [...hl.cells].sort((a, b) => a.x0 - b.x0);
    // the column of the cell just read, when it went to one column
    let prev: { ci: number; x1: number } | null = null;
    cells.forEach((c, k) => {
      if (c.x1 < left - 4) return;
      const overl = columns.map((col, ci) => (overlap(c.x0, c.x1, col.x0 - slackLeft, col.right + slackRight) ? ci : -1)).filter((ci) => ci >= 0);
      const parts = overl.length > 1 ? splitByYear(c.text, overl.length) : null;
      if (overl.length === 1) own[overl[0]].push(c.text);
      else if (parts) overl.forEach((ci, k) => own[ci].push(parts[k]));
      else if (overl.length) for (const ci of overl) span[ci].push(c.text);
      else if (prev && !/\d/.test(c.text)) {
        // a word printed between two columns that carries on the words of the column to its left
        // ("For the period" / "ended 30th June," over a column narrower than its heading): it joins
        // that column when it sits closer to the word before it than to the word after it
        const gap = c.x0 - prev.x1;
        const next = cells[k + 1];
        if (gap <= 14 && (!next || next.x0 - c.x1 > gap)) {
          own[prev.ci].push(c.text);
          prev = { ci: prev.ci, x1: c.x1 };
          return;
        }
      }
      prev = overl.length === 1 ? { ci: overl[0], x1: c.x1 } : null;
    });
  }
  // Header cells centred over a column but narrower than it may miss the overlap test
  columns.forEach((col, ci) => {
    if (own[ci].length) return;
    const cx = (col.x0 + col.right) / 2;
    let best: Cell | null = null;
    let bd = Infinity;
    for (const hl of headerLines)
      for (const c of hl.cells) {
        const d = Math.abs((c.x0 + c.x1) / 2 - cx);
        if (d < bd && d < 30 && c.x1 - c.x0 < (col.right - col.x0) * 2.5) {
          bd = d;
          best = c;
        }
      }
    if (best) own[ci].push(best.text);
  });
  return columns.map((_, ci) => {
    const header = [...span[ci], ...own[ci]].join(' ').trim();
    return {
      header,
      own: own[ci].join(' ').trim(),
      period: periodFromHeader(own[ci].join(' '), span[ci].join(' '), { column: true }) ?? periodFromHeader(header, '', { column: true }),
    };
  });
  };
  let named = headings(10, 4);
  // Two columns side by side under one period: a heading that only comes near the second ("As at July" /
  // "31" / "2025" beside "As at March 31," / "2025") was taken for both. It is given to the column it
  // stands over, where that tells every column apart.
  const once = (h: typeof named) => new Set(h.map((x) => x.period?.key ?? '')).size === h.length && h.every((x) => x.period);
  if (columns.length > 1 && named.every((x) => x.period) && !once(named)) {
    const strict = headings(-6, 0);
    if (once(strict)) named = strict;
  }
  columns.forEach((col, ci) => Object.assign(col, named[ci]));
  // Drop reference/metadata columns (e.g. "Note No.", "Sr. No.", "Schedule") sitting between the
  // stub labels and the data columns: spanning titles above them would otherwise lend them a date
  // and steal the first period's figures (Shigarov et al. 2016: separate metadata from data cells).
  const STUB_HEADING = /^(?:note|notes|note\s+no\.?|annx\.?|annexure|schedule|sr\.?\s*no\.?|sl\.?\s*no\.?)$/i;
  const TRAILING_STUB = /\b(?:note\s+no\.?|sr\.?\s*no\.?|sl\.?\s*no\.?)$/i;
  const REF_CELL = /^(?:\d{1,3}(?:\.\d{1,2})?[a-z]?|[-–—]|nil|n\.?a\.?)$/i;
  const keep = columns.map((col, ci) => {
    if (ci === columns.length - 1) return true;
    const namedStub = STUB_HEADING.test((col.own ?? '').trim()) || TRAILING_STUB.test(col.header);
    if (!namedStub) return true;
    const vals = rows.map((r) => r.values[ci]?.text.trim()).filter((v): v is string => !!v);
    return vals.length > 0 && !vals.every((v) => REF_CELL.test(v));
  });
  if (keep.some((k) => !k) && keep.filter(Boolean).length >= 1) {
    const keptCols = columns.filter((_, ci) => keep[ci]);
    columns.length = 0;
    columns.push(...keptCols);
    for (const r of rows) r.values = r.values.filter((_, ci) => keep[ci]);
  }
  // caption and scale: look a few lines above the header block
  const capLines: string[] = [];
  const startCap = first - headerLines.length - 1;
  for (let i = startCap; i >= 0 && i >= startCap - 4; i--) capLines.push(lines[i].text);
  const headerText = headerLines.map((h) => h.text).join(' | ');
  const headed = detectScale([headerText, ...capLines].join(' '));
  const scale = headed ?? detectScale(page.text.slice(0, 600));
  const caption = capLines.find((t) => t.length > 12 && !/^\(.*\)$/.test(t.trim())) ?? capLines[0] ?? '';

  return {
    page: page.pageNo,
    printedPage: page.printedPage,
    caption,
    context: capLines,
    scale,
    ...(scale ? { scaleFrom: headed ? ('header' as const) : ('page-top' as const) } : {}),
    columns,
    rows,
    headerText,
    bbox: [Math.min(...rows.map((r) => r.x0)), lines[last].y - 2, Math.max(...rows.map((r) => r.x1)), lines[first].y + 12],
  };
}

function isDataLike(ln: Line, used: Set<Cell>): boolean {
  // A line of prose with a couple of numbers is not a table row.
  const textCells = ln.cells.filter((c) => !used.has(c));
  const textLen = textCells.reduce((s, c) => s + c.text.length, 0);
  return !(textLen > 140 && used.size < 2);
}

function overlap(a0: number, a1: number, b0: number, b1: number): boolean {
  return Math.min(a1, b1) - Math.max(a0, b0) > -1;
}

// ---------------------------------------------------------------------------
// Query helpers
// ---------------------------------------------------------------------------

export interface RowMatch {
  table: Table;
  row: TRow;
  score: number;
}

export function findRows(tables: Table[], spec: LabelSpec): RowMatch[] {
  const out: RowMatch[] = [];
  for (const t of tables)
    for (const r of t.rows) {
      const s = matchLabel(r.label, spec);
      if (s > 0) out.push({ table: t, row: r, score: s });
    }
  return out.sort((a, b) => b.score - a.score);
}

/** Value of a row for a given period key (null when the column is absent). */
export function valueFor(table: Table, row: TRow, periodKey: string): TCell | null {
  const idx = table.columns.findIndex((c) => c.period?.key === periodKey);
  if (idx < 0) return null;
  return row.values[idx] ?? null;
}

export function tablePeriods(table: Table): string[] {
  return table.columns.map((c) => c.period?.key).filter((k): k is string => !!k);
}

export function rowText(row: TRow): string {
  return `${row.label} ${row.values.map((v) => v?.text ?? '').join(' ')}`.trim();
}

export function tableHas(table: Table, phrase: string): boolean {
  return norm(`${table.caption} ${table.headerText}`).includes(norm(phrase));
}

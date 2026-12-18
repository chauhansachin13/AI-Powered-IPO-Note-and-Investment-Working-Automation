// Anchor allocation filing (intimation letter to the stock exchanges).
// An investor's name wraps over several lines while its figures stay on one. Where that line sits
// (at the top, the middle or the bottom of the name) differs from letter to letter, so rows are
// rebuilt from geometry: the layout that accounts for every name line of the table is the one used.

import type { Cell, Line, ParsedPage, TableValue } from '../types';
import { monthNumber, parseDate } from '../util/dates';
import { parseNumber } from '../util/numbers';
import { readCheckedAllocations, readCheckedAllocationsFused } from './anchorChecked';
import { withSecondFigures } from '../ocr/agree';
import { RUPEE_LOOKALIKES } from '../ocr/rupee';
import { add, ExtractContext, firstFlat, intOf, lineBox, money, noteUnread } from './common';
import { decideLayouts, joinWrapped, Run } from './rowLayout';

// "<S. No.> <name> <shares> <% of anchor portion> <price> <amount>"; the serial number may have no
// dot and the price no decimals ("1 FUND 1,90,188 8.80% 1665 31,66,63,020.00")
const VALUE_LINE_STRICT = /^(?:(\d{1,3})\.?\s+)?(.*?)\s*(\d{1,3}(?:,\d{2,3})+|\d{1,3})\s+(\d{1,3}\.\d{2})%\s+([\d,]+(?:\.\d{2})?)\s+([\d,]+\.\d{2})$/;
// On a page with a text layer the percentage may come without its % sign and the amount without
// paise ("1. FUND 412,500 21.25 160 66,000,000"): an amount without paise is grouped in thousands,
// and every row is checked by arithmetic (shares x price = amount) later. A page read by OCR keeps
// the stricter form, whose marks keep stray figures of a broken scan out of the table.
const VALUE_LINE = /^(?:(\d{1,3})\.?\s+)?(.*?)\s*(\d{1,3}(?:,\d{2,3})+|\d{1,3})\s+(\d{1,3}\.\d{2})\s?%?\s+([\d,]+(?:\.\d{2})?)\s+(\d{1,3}(?:,\d{2,3})+(?:\.\d{2})?|\d+\.\d{2})$/;
const valueLineFor = (page: ParsedPage) => (page.source === 'ocr' ? VALUE_LINE_STRICT : VALUE_LINE);
/** one figure of a row as its own cell: shares, percentage, price or amount */
const FIGURE_CELL = /^(?:\d{1,3}(?:,\d{2,3})+(?:\.\d{2})?|\d{1,5}(?:\.\d{1,2})?)\s?%?$/;
/** how far below a row's line (in points) the rest of its figures may have been set */
const SPLIT_ROW_GAP = 16;
// "TOTAL <shares> [<%>] <amount>": the percentage, its % sign and the paise are not always printed
const TOTAL_LINE = /^TOTAL\s+([\d,]+)(?:\s+(\d{1,3}(?:\.\d{1,2})?)\s*%?)?\s+([\d,]+(?:\.\d{2})?)$/i;
// Some letters print the main table's total row without the word "TOTAL" ("1,23,456 2,34,56,789" or with a "%" column);
// requiring "%" on any middle figure prevents a bare "shares price amount" row from matching.
const UNLABELED_TOTAL_LINE = /^(\d{1,3}(?:,\d{2,3})+|\d{4,})(?:\s+(\d{1,3}(?:\.\d{1,2})?)\s*%)?\s+(\d{1,3}(?:,\d{2,3})+(?:\.\d{2})?|\d{5,}(?:\.\d{2})?)$/;
// Narrative prose separating the main allocation table from the mutual-fund and insurer sub-tables.
const SUBTABLE_TRANSITION = /^Out of the total allocation\b/i;
/** A line as the TOTAL pattern reads it: without the bars and rules OCR adds between and after the figures of a scanned row ("Total 62,40,518 | 100.00% ..."). */
const totalText = (s: string) => s.trim().replace(/\s*\|\s*/g, ' ').replace(/[\s|\][_—-]+$/, '');
const isTotalText = (s: string) => {
  const t = totalText(s);
  return TOTAL_LINE.test(t) || UNLABELED_TOTAL_LINE.test(t);
};
/** A serial number in its own cell: "7", "7.", "(7)". */
const SERIAL = /^\(?\d{1,3}[.)]?$/;
/** Text in the name column that is a heading or a sentence, not part of a name. */
const NOT_A_NAME = /^(Out of the total|All capitalized|Set forth|Name of|No\. of)/i;

export interface AnchorRow {
  table: number;
  sno: number | null;
  name: string;
  shares: number;
  pct: number;
  price: number;
  amount: number;
  page: ParsedPage;
  lines: Line[];
}

export interface AnchorTotal {
  table: number;
  shares: number;
  pct: number | null;
  amount: number;
  /** false when the figures cannot be a real total (OCR garble): the line still ends its table */
  legible: boolean;
  page: ParsedPage;
  line: Line;
}

/** A TOTAL line's figures, kept only when they can be a real total: an allocation runs to
 * thousands of shares (grouped or four digits and more) and every share costs at least one rupee. */
function totalOf(text: string, table: number, page: ParsedPage, line: Line): AnchorTotal {
  const t = totalText(text);
  const m = TOTAL_LINE.exec(t) ?? UNLABELED_TOTAL_LINE.exec(t)!;
  const shares = intOf(m[1])!;
  const amount = parseNumber(m[3]).value!;
  const legible = (/,/.test(m[1]) || m[1].length >= 4) && amount >= shares;
  return { table, shares, pct: m[2] !== undefined ? +m[2] : null, amount, legible, page, line };
}

interface ValueLine {
  i: number;
  m: RegExpExecArray;
  /** the cells in front of the four figures; null when one cell runs the name into the figures */
  head: Cell[] | null;
}

/** The rows of one table on one page: their value lines and the name lines around them. */
interface Segment {
  values: ValueLine[];
  pre: number[];
  /** between[r]: the name lines after value line r and before value line r + 1 */
  between: number[][];
  post: number[];
  /** name text starts at or right of this x; null when no name text was found */
  nameLeft: number | null;
  /** the x all name lines start at when names are set flush left; null when they are centred */
  flushX: number | null;
  /** right edge of the serial number column; null when the table has none */
  serialRight: number | null;
}

/**
 * The lines of a page with the figures of a split row put back on its first line. Where an
 * investor's name wraps, the figures of its row may be set at different heights: some on the line
 * with the serial number, the rest on the next line ("3. A FUND 150,000 12.50 160" / "LIMITED
 * 24,000,000"). Two lines are joined only when their figures together are one row in column order
 * (shares, percentage, price, amount) that agrees by arithmetic (shares x price = amount), and the
 * second line does not start a row of its own. Where the shares and the amount both come from the
 * second line, that arithmetic holds whatever the first line was (every row has the same price), so
 * the percentage must also be the shares' share of `allocated`, the shares the letter's total line
 * allocates; without that total they are not joined. A line left without cells is dropped; nothing
 * else changes.
 */
export function rejoinSplitRows(lines: Line[], allocated: number | null = null): Line[] {
  const out = lines.slice();
  const figs = (l: Line) => l.cells.filter((c) => FIGURE_CELL.test(c.text.trim()));
  const value = (t: string) => Number(t.replace(/[,%\s]/g, ''));
  for (let i = 0; i + 1 < out.length; i++) {
    const a = out[i];
    const b = out[i + 1];
    if (VALUE_LINE.test(a.text.trim()) || TOTAL_LINE.test(totalText(a.text)) || TOTAL_LINE.test(totalText(b.text))) continue;
    if (Math.abs(a.y - b.y) > SPLIT_ROW_GAP) continue;
    const fa = figs(a);
    const fb = figs(b);
    if (!fa.length || !fb.length) continue;
    // the second line must not open a row: no serial number in front of its name
    const firstB = b.cells.find((c) => c.text.trim());
    if (firstB && SERIAL.test(firstB.text.trim()) && firstB.x1 < Math.min(...fb.map((c) => c.x0)) - 40) continue;
    // the first line's figures and the second's do not share a column
    if (fa.some((x) => fb.some((y) => x.x0 < y.x1 && y.x0 < x.x1))) continue;
    const all = [...fa, ...fb].sort((p, q) => p.x0 - q.x0);
    if (all.length !== 4) continue;
    const [shares, pct, price, amount] = all.map((c) => c.text.trim());
    if (!/^\d{1,3}(?:,\d{2,3})*$/.test(shares) || !/^\d{1,3}\.\d{2}\s?%?$/.test(pct) || !/^[\d,]+(?:\.\d{2})?$/.test(price) || !/^[\d,]+(?:\.\d{2})?$/.test(amount)) continue;
    if (Math.abs(value(shares) * value(price) - value(amount)) > 1) continue;
    // shares and amount both from the second line: the percentage on the first must be theirs
    if (fb.includes(all[0]) && fb.includes(all[3]) && (!allocated || Math.abs((value(shares) / allocated) * 100 - value(pct)) > 0.006)) continue;
    const keepA = a.cells.filter((c) => !fa.includes(c));
    const cellsA = [...keepA, ...all.map((c) => ({ ...c, y: a.y }))].sort((p, q) => p.x0 - q.x0);
    const cellsB = b.cells.filter((c) => !fb.includes(c));
    out[i] = { ...a, cells: cellsA, x0: Math.min(...cellsA.map((c) => c.x0)), x1: Math.max(...cellsA.map((c) => c.x1)), text: cellsA.map((c) => c.text).join(' ') };
    if (cellsB.length) out[i + 1] = { ...b, cells: cellsB, x0: Math.min(...cellsB.map((c) => c.x0)), x1: Math.max(...cellsB.map((c) => c.x1)), text: cellsB.map((c) => c.text).join(' ') };
    else out.splice(i + 1, 1);
  }
  return out;
}

/** The cells in front of a row's four figures (shares, percentage, price, amount): its serial number and name fragment. */
function headCells(ln: Line): Cell[] | null {
  let need = 4;
  let k = ln.cells.length;
  while (k > 0 && need > 0) {
    const words = ln.cells[k - 1].text.trim().split(/\s+/).filter(Boolean).length;
    if (words > need) return null;
    need -= words;
    k--;
  }
  return need === 0 ? ln.cells.slice(0, k) : null;
}

/**
 * Rows of the allocation tables of a letter. The table counter moves on at each TOTAL line
 * (0 = all anchor investors, 1 = mutual fund schemes, 2 = insurers and pension funds).
 * `doubts` lists what could not be settled from the layout; the caller lowers its confidence.
 * `allocated`, the shares the letter's opening sentence allocates to anchor investors, where it was
 * read: a line without the word TOTAL is the main table's total only when it gives that many shares
 * (a wrapped investor row, "7,35,296 10,00,00,256", reads like an unlabelled total).
 */
export function parseAnchorRows(pagesIn: ParsedPage[], allocatedInProse: number | null = null): { rows: AnchorRow[]; totals: AnchorTotal[]; doubts: string[] } {
  // a row whose name wraps may have its figures set on two lines: they are put back on one first,
  // on pages with a text layer, checked against the shares the letter's total line allocates
  const firstTotal = pagesIn.flatMap((p) => p.lines).find((l) => TOTAL_LINE.test(totalText(l.text)));
  const allocated = firstTotal ? intOf(TOTAL_LINE.exec(totalText(firstTotal.text))![1]) : null;
  const pages = pagesIn.map((p) => (p.source === 'ocr' ? p : { ...p, lines: rejoinSplitRows(p.lines, allocated) }));
  const rows: AnchorRow[] = [];
  const totals: AnchorTotal[] = [];
  const doubts: string[] = [];
  let table = 0;

  // ---- pass 1: per page, the tables' value lines and the name lines around them
  interface PageWork {
    page: ParsedPage;
    tIdx: number[];
    breakIdx: number[];
    segs: Segment[];
    nameText: (i: number, seg: Segment) => string;
    serialOn: (i: number, seg: Segment) => number | null;
    inTable: (i: number, seg: Segment) => 'name' | 'serial' | 'other';
  }
  const work: PageWork[] = [];
  for (const page of pages) {
    const L = page.lines;
    const values: ValueLine[] = [];
    const VL = valueLineFor(page);
    L.forEach((l, i) => {
      const m = VL.exec(l.text.trim());
      if (m) values.push({ i, m, head: headCells(l) });
    });
    const tIdx = L.map((l, i) => (isTotalText(l.text) ? i : -1)).filter((i) => i >= 0);
    const breakIdx = L.map((l, i) => (SUBTABLE_TRANSITION.test(l.text.trim()) ? i : -1)).filter((i) => i >= 0);
    const splitIdx = [...new Set([...tIdx, ...breakIdx])].sort((a, b) => a - b);
    const isValue = new Set(values.map((v) => v.i));
    const isTotal = new Set(tIdx);
    // a TOTAL line (or sub-table transition prose) ends a table: value lines on either side are separate runs
    const runs: ValueLine[][] = [];
    for (const v of values) {
      const prev = runs.length ? runs[runs.length - 1][runs[runs.length - 1].length - 1] : null;
      if (prev && !splitIdx.some((t) => t > prev.i && t < v.i)) runs[runs.length - 1].push(v);
      else runs.push([v]);
    }
    // the figures start at the shares column; names lie to its left
    const figX = (seg: Segment) => Math.min(page.width, ...seg.values.map((v) => (v.head ? L[v.i].cells[v.head.length].x0 : Infinity)));
    const isSerialCell = (c: Cell, seg: Segment) =>
      SERIAL.test(c.text.trim()) && (seg.serialRight !== null ? c.x1 <= seg.serialRight + 1 : seg.nameLeft === null || c.x1 <= seg.nameLeft + 3);
    const nameCells = (i: number, seg: Segment) => L[i].cells.filter((c) => c.text.trim() && !isSerialCell(c, seg));
    const nameText = (i: number, seg: Segment) => nameCells(i, seg).map((c) => c.text.trim()).join(' ');
    const serialOn = (i: number, seg: Segment) => {
      const c = L[i].cells.find((x) => isSerialCell(x, seg));
      return c ? parseInt(c.text.replace(/\D/g, ''), 10) : null;
    };
    const inTable = (i: number, seg: Segment): 'name' | 'serial' | 'other' => {
      if (isValue.has(i) || isTotal.has(i) || seg.nameLeft === null) return 'other';
      const cells = nameCells(i, seg);
      if (!cells.length) return L[i].cells.some((c) => isSerialCell(c, seg)) ? 'serial' : 'other';
      if (NOT_A_NAME.test(nameText(i, seg))) return 'other';
      const fx = figX(seg);
      if (cells[0].x0 < seg.nameLeft || !cells.every((c) => c.x1 <= fx + 1)) return 'other';
      return seg.flushX === null || Math.abs(cells[0].x0 - seg.flushX) <= 4 ? 'name' : 'other';
    };
    const segs: Segment[] = [];
    runs.forEach((run, k) => {
      const seg: Segment = { values: run, pre: [], between: [], post: [], nameLeft: null, flushX: null, serialRight: null };
      const fx = figX(seg);
      const first = run[0].i;
      const last = run[run.length - 1].i;
      const text = (i: number) => L[i].cells.filter((c) => c.text.trim());
      const inside: number[] = [];
      for (let r = 0; r + 1 < run.length; r++) for (let i = run[r].i + 1; i < run[r + 1].i; i++) inside.push(i);
      // where name text starts: on the value lines and on the lines between them
      const starts: number[] = [];
      for (const v of run) for (const c of v.head ?? []) if (c.text.trim() && !SERIAL.test(c.text.trim())) starts.push(c.x0);
      for (const i of inside) {
        const c = text(i).find((x) => !SERIAL.test(x.text.trim()));
        if (c && text(i).every((x) => x.x1 <= fx + 1)) starts.push(c.x0);
      }
      if (!starts.length) {
        // no name text on or between the value lines: take it from the lines directly around them
        for (const i of [first - 1, last + 1]) {
          const c = i >= 0 && i < L.length && !isValue.has(i) && !isTotal.has(i) ? text(i).find((x) => !SERIAL.test(x.text.trim())) : undefined;
          if (c && text(i).every((x) => x.x1 <= fx + 1)) starts.push(c.x0);
        }
      }
      if (starts.length) {
        const minStart = Math.min(...starts);
        // serial numbers stand in their own column left of the names: in front of the figures, on a
        // line of their own, or beside a line of the name
        const serialEnds: number[] = [];
        for (const i of [...run.map((v) => v.i), ...inside]) {
          const c = text(i)[0];
          if (c && SERIAL.test(c.text.trim()) && c.x1 < minStart) serialEnds.push(c.x1);
        }
        seg.serialRight = serialEnds.length ? Math.max(...serialEnds) : null;
        // names set flush left all start at one x; names centred in their column start anywhere right of the serial numbers
        const count = new Map<number, number>();
        for (const x of starts) count.set(Math.round(x), (count.get(Math.round(x)) ?? 0) + 1);
        const modeX = [...count.entries()].sort((a, b) => b[1] - a[1])[0][0];
        const flush = starts.filter((x) => Math.abs(x - modeX) <= 1.5).length >= 0.6 * starts.length;
        seg.flushX = flush ? modeX : null;
        seg.nameLeft = seg.serialRight !== null ? seg.serialRight + 0.5 : (flush ? modeX : minStart) - 4;
      }
      const floor = Math.max(k > 0 ? runs[k - 1][runs[k - 1].length - 1].i : -1, ...splitIdx.filter((t) => t < first));
      const ceil = Math.min(k + 1 < runs.length ? runs[k + 1][0].i : L.length, ...splitIdx.filter((t) => t > last));
      for (let i = first - 1; i > floor; i--) {
        const kind = inTable(i, seg);
        if (kind === 'serial') continue;
        if (kind !== 'name' || L[i].y - L[first].y >= 50) break;
        seg.pre.unshift(i);
      }
      for (let r = 0; r + 1 < run.length; r++) {
        const b: number[] = [];
        for (let i = run[r].i + 1; i < run[r + 1].i; i++) if (inTable(i, seg) === 'name') b.push(i);
        seg.between.push(b);
      }
      for (let i = last + 1; i < ceil; i++) {
        const kind = inTable(i, seg);
        if (kind === 'serial') continue;
        if (kind !== 'name') break;
        seg.post.push(i);
      }
      segs.push(seg);
    });
    work.push({ page, tIdx, breakIdx, segs, nameText, serialOn, inTable });
  }

  // ---- pass 2: the layout of each run. A layout is possible when it leaves no name line over and
  // no row without a name; where a run allows several, the letter's other runs and the line
  // spacing decide.
  /** Whether the first cell of a value line is its serial number: a number standing left of the name column. */
  const leadsWithSerial = (c: Cell, seg: Segment) =>
    SERIAL.test(c.text.trim()) && (seg.serialRight !== null ? c.x1 <= seg.serialRight + 1 : seg.nameLeft === null || c.x1 <= seg.nameLeft + 3);
  const fragOf = (v: ValueLine, seg: Segment): string => {
    if (!v.head) return v.m[2];
    const cells = v.head.filter((c) => c.text.trim());
    return (cells.length && leadsWithSerial(cells[0], seg) ? cells.slice(1) : cells).map((c) => c.text.trim()).join(' ');
  };
  const snoOf = (v: ValueLine, seg: Segment): number | null => {
    if (!v.head) return v.m[1] ? +v.m[1] : null;
    const c = v.head.find((x) => x.text.trim());
    return c && leadsWithSerial(c, seg) ? parseInt(c.text.replace(/\D/g, ''), 10) : null;
  };
  const all = work.flatMap((w) => w.segs.map((seg) => ({ w, seg })));
  const decided = decideLayouts(
    all.map(({ w, seg }): Run => ({
      values: seg.values.map((v) => v.i),
      frag: seg.values.map((v) => fragOf(v, seg) !== ''),
      pre: seg.pre,
      between: seg.between,
      post: seg.post,
      y: (i) => w.page.lines[i].y,
    })),
  );
  const decisionOf = new Map(all.map(({ seg }, k) => [seg, decided[k]]));

  // ---- pass 3: rows in reading order
  let tableHasContent = false;
  let lastTableAdvancedAt = -1;
  for (const w of work) {
    const L = w.page.lines;
    const events = [
      ...w.tIdx.map((i) => ({ i, kind: 'total' as const })),
      ...w.breakIdx.map((i) => ({ i, kind: 'break' as const })),
    ].sort((a, b) => a.i - b.i);
    const seenBreaks = new Set<number>();
    const takeTotalsBefore = (i: number) => {
      for (const ev of events) {
        if (ev.i >= i) break;
        if (ev.kind === 'total') {
          if (!totals.some((x) => x.line === L[ev.i])) {
            // Only accept unlabeled total lines for table 0 (where t0Consistent double-locks against
            // openShares x openPrice); in sub-tables a wrapped investor row can mimic shares/pct/amount.
            const isLabeled = TOTAL_LINE.test(totalText(L[ev.i].text));
            const unlabeledShares = isLabeled ? null : intOf(UNLABELED_TOTAL_LINE.exec(totalText(L[ev.i].text))?.[1] ?? '');
            if (isLabeled || (table === 0 && (allocatedInProse === null || unlabeledShares === allocatedInProse))) {
              totals.push(totalOf(L[ev.i].text, table, w.page, L[ev.i]));
              table++;
              tableHasContent = false;
              lastTableAdvancedAt = w.page.pageNo * 1e5 + ev.i;
            }
          }
        } else if (!seenBreaks.has(ev.i)) {
          seenBreaks.add(ev.i);
          // A sub-table transition ("Out of the total allocation...") only advances the counter when
          // the preceding table did not already end in a recognised total row.
          if (tableHasContent && lastTableAdvancedAt < w.page.pageNo * 1e5 + ev.i) {
            table++;
            tableHasContent = false;
            lastTableAdvancedAt = w.page.pageNo * 1e5 + ev.i;
          }
        }
      }
    };
    for (const seg of w.segs) {
      const { rowsOf, doubt } = decisionOf.get(seg)!;
      if (doubt === 'two-layouts') doubts.push(`Page ${w.page.pageNo}: the lines of the investor names fit more than one row layout, and the spacing does not settle which`);
      if (doubt === 'no-layout') doubts.push(`Page ${w.page.pageNo}: the lines of the investor names do not fit a regular row layout; each line was given to the nearest row`);
      // text inside the table that is neither a name nor a figure means the layout was not understood
      const used = new Set<number>(rowsOf.flatMap((x, r) => [...x.above, seg.values[r].i, ...x.below]));
      const top = Math.min(...used);
      const bottom = Math.max(...used);
      let stray = 0;
      for (let i = top + 1; i < bottom; i++) if (!used.has(i) && w.inTable(i, seg) !== 'serial' && L[i].text.trim()) stray++;
      if (stray) doubts.push(`Page ${w.page.pageNo}: ${stray} ${stray === 1 ? 'line' : 'lines'} of text inside the allocation table could not be given to a row`);
      // serial numbers printed away from the figures (on their own line, or beside a line of the name)
      const loose: { i: number; n: number }[] = [];
      for (let i = top - 1; i <= bottom; i++) {
        if (i < 0 || seg.values.some((v) => v.i === i)) continue;
        const kind = w.inTable(i, seg);
        const n = kind === 'serial' || (kind === 'name' && used.has(i)) ? w.serialOn(i, seg) : null;
        if (n !== null) loose.push({ i, n });
      }
      seg.values.forEach((v, r) => {
        takeTotalsBefore(v.i);
        const mine = [...rowsOf[r].above, v.i, ...rowsOf[r].below];
        let sno = snoOf(v, seg);
        if (sno === null) {
          // the serial number whose line lies inside this row, else the nearest one above its figures
          const yTop = L[mine[0]].y;
          const yBottom = L[mine[mine.length - 1]].y;
          const dist = (x: { i: number }) => (L[x.i].y > yTop ? L[x.i].y - yTop : L[x.i].y < yBottom ? yBottom - L[x.i].y : 0);
          const near = loose.filter((x) => dist(x) < 9).sort((a, b) => dist(a) - dist(b))[0];
          if (near) {
            sno = near.n;
            loose.splice(loose.indexOf(near), 1);
          }
        }
        rows.push({
          table,
          sno,
          name: joinWrapped(mine.map((i) => (i === v.i ? fragOf(v, seg) : w.nameText(i, seg)))),
          shares: intOf(v.m[3])!,
          pct: +v.m[4],
          price: parseNumber(v.m[5]).value!,
          amount: parseNumber(v.m[6]).value!,
          page: w.page,
          lines: mine.map((i) => L[i]),
        });
        tableHasContent = true;
      });
    }
    takeTotalsBefore(L.length);
  }
  return { rows, totals, doubts };
}

const key = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** A letter's date: "November 30, 2026", "Nov ember 30. 2026" (OCR), "30.11.2026". */
function letterDate(raw: string): string | null {
  if (/^\d/.test(raw)) return parseDate(raw);
  const t = raw
    // a month OCR split in two: "Nov ember 30" -> "November 30"
    .replace(/^([A-Za-z]+) ([a-z]{2,6})(?= \d)/, (m, a: string, b: string) => (monthNumber(a + b) ? a + b : m))
    .replace(/(\d)(?:[,.] ?| )(\d{4})$/, '$1, $2');
  return parseDate(t);
}

export function needsAnchorBlockRescue(pages: ParsedPage[]): boolean {
  if (!pages.some((p) => p.source === 'ocr' && p.ocrEngine !== 'cloud')) return false;
  const full = pages.map((p) => p.text.replace(/\s+/g, ' ')).join('\n');
  const m = /allocation of (\d{1,2}\s\d,\d{2},\d{3}|\d{1,3}(?:[.,]\d{2,3})+|\d{4,})(?: [EF]'?quity Shar\w{1,3})?(?: in aggregate)?,?(?: having (?:a )?face value of (?:Rs\.?|₹)\s?\d+(?:\/-)?\s+\w{3,5})? to (?:the )?Anchor Investors at (?:(?:the|an) )?Anchor Investor (?:Allocation|Offer|Issue) Price(?: of)?\s*(?:Rs\.?\s?|[₹XTZ%¥]\s?)?([\d,]+(?:\.\d+)?)/i.exec(full);
  if (!m) return false;
  const openShares = intOf(m[1].replace(/[.,\s]/g, ''));
  let openPrice = parseNumber(m[2]).value;
  if (!openShares || !openPrice) return false;
  const { rows, totals } = parseAnchorRows(pages, openShares);
  const main = rows.filter((r) => r.table === 0);
  const t0 = totals.find((t) => t.table === 0 && t.legible && t.shares === openShares && Math.abs(t.amount - t.shares * openPrice!) <= 1);
  if (t0 && main.length > 0 && main.reduce((s, r) => s + r.shares, 0) === t0.shares) return false;
  if (readCheckedAllocations(pages, openPrice, openShares).table) return false;
  if (m[2].length >= 3 && /^\d/.test(m[2]) && RUPEE_LOOKALIKES.includes(m[2][0])) {
    const cand = parseNumber(m[2].slice(1)).value;
    if (cand && cand > 0 && readCheckedAllocations(pages, cand, openShares).table) return false;
  }
  const secondAlt = pages.map((p) => withSecondFigures(p) ?? p);
  if (secondAlt.some((p, i) => p !== pages[i]) && readCheckedAllocations(secondAlt, openPrice, openShares).table) return false;
  if (pages.some((p) => p.ocrAlt)) {
    const altPages = pages.map((p) => (p.ocrAlt ? { ...p, lines: p.ocrAlt.lines, text: p.ocrAlt.text, ocrAlt: undefined } : p));
    if (readCheckedAllocationsFused(pages, altPages, openPrice, openShares).table) return false;
  }
  return true;
}

export function extractAnchor(ctx: ExtractContext, hintShares: number | null = null, hintPrice: number | null = null): void {
  const P = ctx.parsed;
  const pages = P.pages;
  // a scanned letter may read the date's comma as a full stop ("October 29. 2026")
  const ocrConf = (page: ParsedPage, base: number) => (page.source === 'ocr' ? Math.min(0.9, ((page.ocrConfidence ?? 70) / 100) * 1.05) : base);
  // "November 30, 2026", "Nov ember 30, 2026" (a month OCR split in two) or "30.11.2026"
  const DATE = String.raw`([A-Za-z]+(?: [a-z]{2,6})? \d{1,2}(?:[,.] ?| )\d{4}|\d{1,2}[./-]\d{1,2}[./-]\d{4})`;
  let h = firstFlat(P, new RegExp(String.raw`(?:Board of (?:Directors|the Company)|Board|[IT1l]PO Committee|Committee of (?:the )?Board)[^.]{0,80}?meetings? held on ${DATE}`, 'i'));
  // the letter's own date; page text is searched with its line breaks folded into spaces, so the
  // label is found wherever it sits on the page, not only at the start
  const dateHit = h ?? firstFlat(P, new RegExp(String.raw`\bDate\s*:\s*${DATE}`, 'i'));
  const dateIso = dateHit ? letterDate(dateHit.match[1]) : null;
  if (dateHit && dateIso)
    add(ctx, 'anchor.date', dateIso, {
      raw: dateHit.match[0], page: dateHit.page, excerpt: dateHit.excerpt, bbox: lineBox(dateHit.lines), confidence: ocrConf(dateHit.page, 0.96), method: 'pattern',
    });
  // the rupee sign may be OCR'd as X / T / Z / % / ¥ or written "Rs.", "Shares" as "Sharcs" and "Equity"
  // as "F'quity"; the count's group separators may be read as full stops ("10.24.000"), and a face
  // value clause may sit between the shares and the investors. The words "Equity Shares" may be left
  // out ("allocation of 18,46,270 to Anchor Investors"), and the price called the "Anchor Investor
  // offer price"
  h = firstFlat(
    P,
    // "allocation of an aggregate of N Equity Shares": a few words may stand before the count
    /allocation of (?:an? |the )?(?:aggregate (?:of )?)?(\d{1,2}\s\d,\d{2},\d{3}|\d{1,3}(?:[.,]\d{2,3})+|\d{4,})(?: [EF]'?quity Shar\w{1,3})?(?: in aggregate)?,?(?: having (?:a )?face value of (?:Rs\.?|₹)\s?\d+(?:\/-)?\s+\w{3,5})? to (?:the )?Anchor Investors at (?:(?:the|an) )?Anchor Investor (?:Allocation|Offer|Issue) Price(?: of)?\s*(?:Rs\.?\s?|[₹XTZ%¥]\s?)?([\d,]+(?:\.\d+)?)/i,
  );
  let openShares: number | null = null;
  let openPrice: number | null = null;
  let priceRepairNotes: string[] | undefined;
  let priceConfOverride: number | undefined;
  if (h) {
    const conf = ocrConf(h.page, 0.97);
    const dotted = /\./.test(h.match[1]);
    const spaced = /\s/.test(h.match[1]);
    openShares = intOf(h.match[1].replace(/[.,\s]/g, ''));
    openPrice = parseNumber(h.match[2]).value;
    // Self-consistent OCR rupee-glyph repair on scanned anchor letters (e.g. "2140" -> "140"):
    // accept dropping a leading rupee-lookalike digit ONLY when verified by an arithmetic-verified
    // allocation table whose rows satisfy shares x candPrice = amount and sum exactly to openShares.
    // (Share-premium difference alone is NOT sufficient because dropping the same leading digit from
    // both price and premium leaves their difference unchanged, e.g. 242-232 == 42-32 == 10.)
    const rawPrice = h.match[2];
    if (h.page.source === 'ocr' && openPrice !== null && openShares && rawPrice.length >= 3 && /^\d/.test(rawPrice) && RUPEE_LOOKALIKES.includes(rawPrice[0])) {
      const candPrice = parseNumber(rawPrice.slice(1)).value;
      if (candPrice !== null && candPrice > 0) {
        const curTable = readCheckedAllocations(pages, openPrice, openShares).table;
        const priceVerified = (t: typeof curTable) => (t ? t.rows.filter((r) => r.basis !== 'shares-pct').length : 0);
        const curPv = priceVerified(curTable);
        // Only try stripping the leading lookalike digit when the raw price has zero amount-verified
        // rows (shares x price = amount); a table verified solely by shares/pct ignores the price.
        const candTable = curPv === 0 ? readCheckedAllocations(pages, candPrice, openShares).table : null;
        if (candTable && priceVerified(candTable) > curPv) {
          priceRepairNotes = [
            `OCR repair: leading "${rawPrice[0]}" read in place of the rupee sign ("${rawPrice}" -> "${rawPrice.slice(1)}"); verified because ${candTable.rows.length} allocation rows verify shares x ${candPrice} = amount and sum to ${openShares.toLocaleString('en-IN')}`,
          ];
          priceConfOverride = Math.min(conf, 0.9);
          openPrice = candPrice;
        }
      }
    }
    add(ctx, 'anchor.shares', openShares, {
      raw: h.match[1], page: h.page, excerpt: h.excerpt, bbox: lineBox(h.lines), confidence: dotted || spaced ? Math.min(conf, 0.8) : conf, method: 'pattern',
      notes: dotted
        ? [`Group separators read as full stops on the scanned page ("${h.match[1]}")`]
        : spaced
          ? [`Stray space inside share count on the scanned page ("${h.match[1]}")`]
          : undefined,
    });
    add(ctx, 'anchor.price', openPrice, { raw: rawPrice, page: h.page, excerpt: h.excerpt, bbox: lineBox(h.lines), confidence: priceConfOverride ?? conf, method: 'pattern', precision: 0.01, notes: priceRepairNotes });
  } else if (hintShares !== null || hintPrice !== null) {
    openShares = hintShares;
    openPrice = hintPrice;
  }
  const { rows, totals, doubts } = parseAnchorRows(pages, openShares);
  const main = rows.filter((r) => r.table === 0);
  const mf = rows.filter((r) => r.table === 1);
  const ins = rows.filter((r) => r.table === 2);
  const rawT0 = totals.find((t) => t.table === 0 && t.legible);
  // Double-lock gate: reject a candidate main-table total if it conflicts with the letter's stated
  // share count or violates shares x allocation price = amount (prevents a sub-table total from
  // being mistaken for the main book total when the main total row is unlabeled or lost).
  const t0Consistent =
    !!rawT0 &&
    (openShares === null || rawT0.shares === openShares) &&
    (openPrice === null || Math.abs(rawT0.amount - rawT0.shares * openPrice) <= 1);
  const t0 = t0Consistent ? rawT0 : undefined;
  if (rawT0 && !t0Consistent) {
    noteUnread(
      ctx,
      ['anchor.amount', 'anchor.shares'],
      `Anchor allocation: total row ("${rawT0.line.text.trim()}" on page ${rawT0.page.pageNo}) does not match the opening allocation statement (${openShares?.toLocaleString('en-IN') ?? '?'} shares at ₹${openPrice ?? '?'}); ignored as likely sub-table or misread total.`,
    );
  }
  const garbled = totals.find((t) => t.table === 0 && !t.legible);
  if (garbled) noteUnread(ctx, ['anchor.allocations', 'anchor.investorCount'], `Anchor allocation: the total row could not be read ("${garbled.line.text.trim()}" on page ${garbled.page.pageNo}); its figures are not used`);
  // a letter the line reader cannot follow (a scan, or figures printed another way): the table is
  // read figure by figure, each row checked against the allocation price and the total allocated
  const lineReaderAddsUp = !!t0 && main.length > 0 && main.reduce((s, r) => s + r.shares, 0) === t0.shares;
  // the line reader's names are sure when its layout raised no doubt and every row of the letter's
  // sub-tables (mutual funds, insurers) is a row of its main table; when they are not, the table
  // read figure by figure is tried too, and preferred where it is found
  const subKey = (r: AnchorRow) => `${r.shares}|${key(r.name).slice(0, 12)}`;
  const mainRowKeys = new Set(main.map(subKey));
  const lineNamesSure = !doubts.length && [...mf, ...ins].every((r) => mainRowKeys.has(subKey(r)));
  let checked = (!lineReaderAddsUp || !lineNamesSure) && openShares && openPrice ? readCheckedAllocations(pages, openPrice, openShares) : null;
  // where no table adds up on a scanned letter read twice by OCR, the figures the two readings
  // disagree on are tried as the second reading gives them; a table is still taken only when its
  // rows agree through the price and add up exactly to the total allocated
  let secondFigures = false;
  let fusedFromAlt = 0;
  let fromBlockPass = false;
  if (checked && !checked.table && openShares && openPrice) {
    const alt = pages.map((p) => withSecondFigures(p) ?? p);
    const again = alt.some((p, i) => p !== pages[i]) ? readCheckedAllocations(alt, openPrice, openShares) : null;
    if (again?.table) {
      checked = again;
      secondFigures = true;
    } else if (pages.some((p) => p.ocrAlt)) {
      const altPages = pages.map((p) => (p.ocrAlt ? { ...p, lines: p.ocrAlt.lines, text: p.ocrAlt.text, ocrAlt: undefined } : p));
      const fused = readCheckedAllocationsFused(pages, altPages, openPrice, openShares);
      if (fused.table) {
        checked = fused;
        fusedFromAlt = fused.table.fusedFromAlt ?? 0;
      }
    }
    if (!checked.table && pages.some((p) => p.ocrBlock)) {
      const blkPages = pages.map((p) => (p.ocrBlock ? { ...p, lines: p.ocrBlock.lines, text: p.ocrBlock.text, ocrAlt: undefined, ocrBlock: undefined } : p));
      const blkSolo = readCheckedAllocations(blkPages, openPrice, openShares);
      if (blkSolo.table) {
        checked = blkSolo;
        fromBlockPass = true;
      } else {
        const altPages = pages.map((p) => (p.ocrAlt ? { ...p, lines: p.ocrAlt.lines, text: p.ocrAlt.text, ocrAlt: undefined, ocrBlock: undefined } : p));
        const fusedPri = readCheckedAllocationsFused(pages, blkPages, openPrice, openShares);
        const fusedAlt = !fusedPri.table && pages.some((p) => p.ocrAlt) ? readCheckedAllocationsFused(altPages, blkPages, openPrice, openShares) : null;
        const win = fusedPri.table ? fusedPri : fusedAlt?.table ? fusedAlt : null;
        if (win?.table) {
          checked = win;
          fromBlockPass = true;
          fusedFromAlt = win.table.fusedFromAlt ?? 0;
        }
      }
    }
  }
  const ct = checked?.table ?? null;
  if (t0) {
    add(ctx, 'anchor.amount', t0.amount, { raw: t0.line.text, page: t0.page, excerpt: `Anchor allocation — ${t0.line.text}`, bbox: lineBox([t0.line]), confidence: 0.97, method: 'table', precision: 0.01 });
    add(ctx, 'anchor.shares', t0.shares, { raw: t0.line.text, page: t0.page, excerpt: `Anchor allocation — ${t0.line.text}`, bbox: lineBox([t0.line]), confidence: 0.96, method: 'table' });
  } else if (ct?.total) {
    // the total line of the table, its shares and amount agreeing through the allocation price
    const tl = ct.total;
    const at = { raw: tl.line.text, page: tl.page, excerpt: `Anchor allocation, total line — ${tl.line.text.trim()}`, bbox: lineBox([tl.line]), method: 'table' as const };
    const note = `Total line of the allocation table: ${tl.shares.toLocaleString('en-IN')} shares x the allocation price = ${tl.amount.toLocaleString('en-IN')}, as printed`;
    add(ctx, 'anchor.amount', tl.amount, { ...at, confidence: 0.93, precision: 0.01, notes: [note] });
    add(ctx, 'anchor.shares', tl.shares, { ...at, confidence: 0.93, notes: [note] });
  } else if (h && openShares && openPrice) {
    // the total row is not legible: every anchor investor pays the allocation price, so the amount
    // is the allocated shares times that price, both stated in the letter's opening paragraph
    add(ctx, 'anchor.amount', Math.round(openShares * openPrice * 100) / 100, {
      raw: `${h.match[1]} x ${h.match[2]}`,
      page: h.page,
      excerpt: h.excerpt,
      bbox: lineBox(h.lines),
      confidence: 0.85,
      method: 'derived-in-source',
      precision: 0.01,
      derivedFrom: ['anchor.shares', 'anchor.price'],
      notes: ['Allocated shares x anchor allocation price, both stated in the letter; the total row of the table could not be read'],
    });
  }
  if (ct) {
    const n = ct.rows.length;
    const first = ct.rows[0];
    const last = ct.rows[n - 1];
    const rowNo = (b: string) => ct.rows.map((r, i) => (r.basis === b ? i + 1 : 0)).filter(Boolean);
    const byPct = rowNo('amount-pct');
    const noAmount = rowNo('shares-pct');
    const checks: string[] = [
      `Each of the ${n} rows is checked by arithmetic against the allocation price (${openPrice}) and the total allocated: shares x price = amount` +
        (byPct.length || noAmount.length ? `, or two of the row's three figures (shares, percentage, amount) where the third did not read` : ''),
      `Row shares add up to the total allocated (${openShares!.toLocaleString('en-IN')})${ct.total ? ', and the total line of the table reads the same' : ''}`,
    ];
    if (byPct.length) checks.push(`Row${byPct.length > 1 ? 's' : ''} ${byPct.join(', ')}: the shares figure did not read; it is the amount divided by the allocation price, and agrees with the printed percentage`);
    if (noAmount.length) checks.push(`Row${noAmount.length > 1 ? 's' : ''} ${noAmount.join(', ')}: the amount did not read; it is the shares x the allocation price (the shares agree with the printed percentage)`);
    const agreed = ct.copies.find((c) => c.sameNames === n);
    for (const c of ct.copies) {
      const other = n - c.sameNames - c.alikeNames;
      checks.push(
        `The letter prints the table again on page ${c.pages.join(', ')}: the figures are the same; ${c.sameNames} of ${n} names read letter for letter the same there` +
          (c.alikeNames ? `, ${c.alikeNames} differ only by a few misread letters` : '') +
          (other ? `, and ${other} differ more` : ''),
      );
    }
    if (secondFigures) checks.push('Where the two OCR readings of the page give different figures, the figures are taken as the second reading gives them: only so do the rows agree through the price and add up to the total');
    if (fromBlockPass) checks.push('Read using the conditional thin-rule-cleaned uniform-block OCR third pass; every row is checked by arithmetic and adds up exactly to the total allocated');
    else if (fusedFromAlt > 0) checks.push(`Fused from the primary and thin-rule-cleaned sparse OCR passes (${fusedFromAlt} row${fusedFromAlt > 1 ? 's' : ''} recovered from the second pass); every row is checked by arithmetic and adds up exactly to the total allocated`);
    if (ct.scanned) checks.push(`The names are read from a scanned page${ct.copies.length ? ' (the copy read with more confidence)' : ''} and cannot be checked by arithmetic${agreed ? '; they read the same in both copies' : '; confirm them against the letter'}`);
    checks.push('Categories (mutual fund, insurer, other) are not assigned from this reading');
    checks.push(...ct.doubts);
    const table: TableValue = {
      columns: ['S. No.', 'Anchor investor', 'Category', 'Shares allocated', '% of anchor portion', 'Price (₹)', 'Amount (₹)'],
      rows: ct.rows.map((r, i) => [i + 1, r.name, 'Not classified', r.shares, r.pct, openPrice, r.amount]),
    };
    const tablePages = Array.from(new Set(ct.rows.map((r) => r.page.pageNo)));
    add(ctx, 'anchor.allocations', table, {
      raw: `${n} anchor investors`,
      page: first.page,
      excerpt: `${n} allocations, ${first.name} ${first.shares.toLocaleString('en-IN')} ... ${last.name} ${last.shares.toLocaleString('en-IN')}`,
      bbox: lineBox(ct.rows.filter((r) => r.page === first.page).flatMap((r) => r.lines)),
      locator: `Allocation table (page${tablePages.length > 1 ? 's' : ''} ${tablePages.join(', ')})`,
      // the figures stand on the arithmetic; names read by OCR are the reviewer's to confirm
      confidence: ct.doubts.length ? 0.6 : !ct.scanned ? 0.93 : agreed ? 0.85 : 0.7,
      method: 'table',
      notes: checks,
    });
    add(ctx, 'anchor.investorCount', n, {
      raw: `${n} rows`,
      page: last.page,
      excerpt: `Allocation table lists ${n} anchor investors; the rows, each checked by arithmetic, add up to the ${openShares!.toLocaleString('en-IN')} shares allocated`,
      bbox: lineBox(ct.rows.filter((r) => r.page === last.page).flatMap((r) => r.lines)),
      confidence: 0.9,
      method: 'derived-in-source',
      notes: ['Number of rows of the allocation table; no row can be missing, since the rows add up to the total allocated'],
    });
  } else if (main.length) {
    const sumShares = main.reduce((s, r) => s + r.shares, 0);
    const sumAmount = main.reduce((s, r) => s + r.amount, 0);
    const checks: string[] = [];
    if (t0) {
      checks.push(sumShares === t0.shares ? `Row shares add up to the total (${t0.shares.toLocaleString('en-IN')})` : `Row shares (${sumShares}) do not add up to the stated total (${t0.shares})`);
      checks.push(Math.abs(sumAmount - t0.amount) < 1 ? 'Row amounts add up to the stated total amount' : `Row amounts (${sumAmount}) differ from the stated total (${t0.amount})`);
    }
    const badAmounts = main.filter((r) => Math.abs(r.shares * r.price - r.amount) > 0.5);
    if (badAmounts.length) checks.push(`${badAmounts.length} rows where shares x price differs from the amount`);
    // a row of the main table and its repeat in a sub-table carry the same shares and the same name
    const rowKey = (r: AnchorRow) => `${r.shares}|${key(r.name).slice(0, 12)}`;
    const mfKeys = new Set(mf.map(rowKey));
    const insKeys = new Set(ins.map(rowKey));
    const category = (r: AnchorRow) => {
      const k = rowKey(r);
      if (mfKeys.has(k)) return 'Domestic mutual fund';
      if (insKeys.has(k)) return 'Life insurer / pension fund';
      return 'Other (FPI / other QIB)';
    };
    // the letter's sub-tables repeat rows of the main table, so a sub-table row that matches no main
    // row means a name was not put together as printed
    const mainKeys = new Set(main.map(rowKey));
    let unmatched = 0;
    for (const [sub, what] of [[mf, 'mutual fund scheme'], [ins, 'insurer and pension fund']] as [AnchorRow[], string][]) {
      if (!sub.length) continue;
      const lost = sub.filter((r) => !mainKeys.has(rowKey(r))).length;
      unmatched += lost;
      checks.push(lost ? `${lost} of ${sub.length} rows of the letter's ${what} table match no row of the main table` : `All ${sub.length} rows of the letter's ${what} table match a row of the main table`);
    }
    checks.push(...doubts);
    const table: TableValue = {
      columns: ['S. No.', 'Anchor investor', 'Category', 'Shares allocated', '% of anchor portion', 'Price (₹)', 'Amount (₹)'],
      rows: main.map((r) => [r.sno, r.name, category(r), r.shares, r.pct, r.price, r.amount]),
    };
    const ok = t0 ? sumShares === t0.shares : false;
    // the figures stand on the total; the names stand on the layout, and a doubt about it is the reviewer's to settle
    const namesSure = !doubts.length && !unmatched;
    add(ctx, 'anchor.allocations', table, {
      raw: `${main.length} anchor investors`,
      page: main[0].page,
      excerpt: `${main.length} allocations, ${main[0].name} ${main[0].shares.toLocaleString('en-IN')} ... ${main[main.length - 1].name} ${main[main.length - 1].shares.toLocaleString('en-IN')}`,
      bbox: lineBox(main.filter((r) => r.page === main[0].page).flatMap((r) => r.lines)),
      locator: 'Allocation table (pages ' + Array.from(new Set(main.map((r) => r.page.pageNo))).join(', ') + ')',
      confidence: !namesSure ? 0.7 : ok ? 0.96 : 0.75,
      method: 'table',
      notes: checks,
    });
    // the row count is the investor count only if no row was lost: the rows add up to the stated
    // total, or the serial numbers run 1, 2, ... N without a gap
    const serialsComplete = main.every((r, i) => r.sno === i + 1);
    if (ok || serialsComplete) {
      add(ctx, 'anchor.investorCount', main.length, {
        raw: `${main.length} rows`,
        page: main[main.length - 1].page,
        excerpt: `Allocation table lists ${main.length} anchor investors (S. No. 1 to ${main[main.length - 1].sno ?? main.length})`,
        confidence: ok ? 0.95 : 0.8,
        method: 'derived-in-source',
        notes: ok ? undefined : ['Serial numbers run without a gap; the table total was not legible'],
      });
    } else {
      noteUnread(ctx, ['anchor.investorCount'], `Anchor allocation table: ${main.length} rows read, but they do not add up to a legible total and the serial numbers have gaps; the number of anchor investors is not stated from this reading.`);
    }
  } else if (checked?.partial) {
    const pt = checked.partial;
    noteUnread(
      ctx,
      ['anchor.allocations', 'anchor.investorCount'],
      `Anchor allocation table: ${pt.rows} rows on page${pt.pages.length > 1 ? 's' : ''} ${pt.pages.join(', ')} could be checked by arithmetic (shares x allocation price = amount). They add up to ${pt.shares.toLocaleString('en-IN')} of the ${openShares!.toLocaleString('en-IN')} shares allocated, so at least one row did not read; the table and the number of anchor investors are not stated from this reading.`,
    );
  }
  const mfProseMatch = firstFlat(
    P,
    /(?<![\d,])(\d{1,3}(?:[,\s.]\d{2,3})+|\d+)(?: Equity Shares)? \(i\.[ec][.,]*\s*([\d.]+)\s*% of the total allocation to (?:the )?Anchor(?: allocated)? Investors\)\s*(?:were|are|have been|has been)(?:\s+allocated)?\s+to (?:(?:[a-z]+ )?\(?(\d+)\)? )?domestic Mutual Funds?/i,
  );
  h = mfProseMatch;
  let proseMfShares: number | null = null;
  if (h) {
    const rawShares = h.match[1].replace(/[,\s.]+/g, '');
    const mfShares = intOf(rawShares);
    const mfPct = +h.match[2];
    const sepRepaired = /[\s.]/.test(h.match[1]);
    // Domain & consistency lock: percentages must lie in [0, 100], and a separator-repaired OCR share
    // count must agree with openShares x mfPct (rejects garbled sentences like "136%" or clipped counts).
    const expected = openShares ? (openShares * mfPct) / 100 : null;
    const consistent = expected === null || mfShares === null || Math.abs(mfShares - expected) <= Math.max(100, 0.015 * expected);
    if (mfPct >= 0 && mfPct <= 100 && (!sepRepaired || consistent)) {
      proseMfShares = consistent ? mfShares : null;
      const base = { page: h.page, excerpt: h.excerpt, bbox: lineBox(h.lines), method: 'pattern' as const };
      // a sentence read from a scanned page is only as sure as the OCR of that page
      if (consistent) {
        add(ctx, 'anchor.mfShares', mfShares, {
          ...base,
          raw: h.match[1],
          confidence: sepRepaired ? Math.min(ocrConf(h.page, 0.85), 0.85) : ocrConf(h.page, 0.97),
          notes: sepRepaired ? [`OCR repair: separator repaired in "${h.match[1]}" (consistent with ${mfPct}% of ${openShares?.toLocaleString('en-IN') ?? 'total'})`] : undefined,
        });
      } else {
        add(ctx, 'anchor.mfShares', mfShares, {
          ...base,
          raw: h.match[1],
          confidence: 0.4,
          notes: [`Share count ${mfShares?.toLocaleString('en-IN')} does not match ${mfPct}% of ${openShares!.toLocaleString('en-IN')} (${Math.round(expected!).toLocaleString('en-IN')}); verify against the letter`],
        });
      }
      add(ctx, 'anchor.mfPct', mfPct, { ...base, raw: h.match[2], confidence: ocrConf(h.page, 0.97), precision: 0.01 });
      if (h.match[3]) add(ctx, 'anchor.mfCount', +h.match[3], { ...base, raw: h.match[3], confidence: ocrConf(h.page, 0.95) });
    }
  } else {
    // none to mutual funds: "0 (zero) (i.e. 0% of the total allocation to Anchor Investors) are
    // allocated to domestic mutual fund", or "No Mutual Funds, Life Insurance Companies, or Pension
    // Funds have submitted applications in the Offer", or "no equity shares are allocated to domestic mutual fund"
    const zero =
      firstFlat(P, /\b(0)\s*\((?:zero|nil)\)(?: Equity Shares)? \(i\.e\.,?\s*(0(?:\.0+)?)\s*% of the total allocation to (?:the )?Anchor Investors\)\s*(?:were|are|have been|has been) allocated to (?:the )?domestic Mutual Funds?/i) ??
      firstFlat(P, /\bNo\s+(?:domestic\s+)?Mutu\s?al\s+Funds?\b[^.]{0,80}?\b(?:have|has)\s+(?:(?:submitted|made)\s+(?:any\s+)?(?:applications?|bids?)|applied)/i) ??
      // "no equity shares are allocated to domestic mutual funds"
      firstFlat(P, /\bno\s+(?:equity\s+)?shares?\s+(?:are|were|have\s+been|has\s+been)\s+allocated\s+to\s+(?:the\s+|any\s+)?(?:domestic\s+)?mutual\s+funds?\b/i);
    if (zero) {
      const base = { page: zero.page, excerpt: zero.excerpt, bbox: lineBox(zero.lines), method: 'pattern' as const, raw: zero.match[0] };
      const note = ['The letter states that no shares were allocated to mutual funds'];
      add(ctx, 'anchor.mfShares', 0, { ...base, confidence: ocrConf(zero.page, 0.95), notes: note });
      add(ctx, 'anchor.mfPct', 0, { ...base, confidence: ocrConf(zero.page, 0.95), precision: 0.01, notes: note });
    }
  }
  h = firstFlat(P, /(?<![\d,])(\d{1,3}(?:[,\s.]\d{2,3})+|\d+)(?: Equity Shares)? \(i\.[ec][.,]*\s*([\d.]+)\s*% of the total allocation to (?:the )?Anchor(?: allocated)? Investors\)\s*(?:were|are|have been|has been)(?:\s+allocated)?\s+to (?:[a-z]+ )?\(?(\d+)\)? Life Insurance/i);
  let proseInsShares: number | null = null;
  if (h) {
    const insShares = intOf(h.match[1].replace(/[,\s.]+/g, ''));
    const insPct = +h.match[2];
    const sepRepaired = /[\s.]/.test(h.match[1]);
    const expected = openShares ? (openShares * insPct) / 100 : null;
    const consistent = expected === null || insShares === null || Math.abs(insShares - expected) <= Math.max(100, 0.015 * expected);
    if (insPct >= 0 && insPct <= 100 && (!sepRepaired || consistent)) {
      proseInsShares = consistent ? insShares : null;
      const base = { page: h.page, excerpt: h.excerpt, bbox: lineBox(h.lines), method: 'pattern' as const };
      add(ctx, 'anchor.insuranceShares', insShares, {
        ...base,
        raw: h.match[1],
        confidence: sepRepaired ? Math.min(ocrConf(h.page, 0.85), 0.85) : ocrConf(h.page, 0.97),
      });
      add(ctx, 'anchor.insurancePct', insPct, { ...base, raw: h.match[2], confidence: ocrConf(h.page, 0.97), precision: 0.01 });
    }
  }
  // the mutual fund sub-table total corroborates the sentence — guard against a mis-indexed
  // Life Insurance / Pension Fund sub-table total when main table rows failed to parse on a scan.
  const t1 = totals.find((t) => t.table === 1 && t.legible);
  const t1MatchesIns = proseInsShares !== null && t1 !== undefined && t1.shares === proseInsShares && t1.shares !== proseMfShares;
  const t1HeadingIsIns =
    t1 !== undefined &&
    (() => {
      const idx = t1.page.lines.indexOf(t1.line);
      const above = t1.page.lines.slice(Math.max(0, idx - 25), Math.max(0, idx)).map((l) => l.text).join(' ');
      return /\b(?:Life\s+Insurance|Pension\s+Funds?)\b/i.test(above) && !/\bMutual\s+Fund\s+Scheme\b/i.test(above);
    })();
  if (t1 && !t1MatchesIns && !t1HeadingIsIns) {
    add(ctx, 'anchor.mfShares', t1.shares, { raw: t1.line.text, page: t1.page, excerpt: `Mutual fund schemes — ${t1.line.text}`, bbox: lineBox([t1.line]), confidence: 0.95, method: 'table' });
    if (t1.pct !== null && t1.pct >= 0 && t1.pct <= 100) add(ctx, 'anchor.mfPct', t1.pct, { raw: t1.line.text, page: t1.page, excerpt: `Mutual fund schemes — ${t1.line.text}`, bbox: lineBox([t1.line]), confidence: 0.95, method: 'table', precision: 0.01 });
  }
  // issuer details repeated on the letter
  h = firstFlat(P, /\bCIN:\s*([LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6})/);
  if (h) add(ctx, 'issuer.cin', h.match[1], { raw: h.match[1], page: h.page, excerpt: h.excerpt, bbox: lineBox(h.lines), confidence: 0.95, method: 'pattern' });
  const red = firstFlat(P, /Red Herring Prospectus dated ([A-Za-z]+ \d{1,2}, \d{4})/i);
  if (red) add(ctx, 'issue.rhpDate', parseDate(red.match[1]), { raw: red.match[1], page: red.page, excerpt: red.excerpt, bbox: lineBox(red.lines), confidence: 0.93, method: 'pattern' });
  const amt = t0 ? money(String(t0.amount), 'INR') : null;
  void amt;
}

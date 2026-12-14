// Selling shareholders of an offer for sale: who sells, in which capacity, how many shares, and at
// what cost of acquisition. An offer document states this in up to three places:
//   - the cover paragraph that names each seller and the shares offered (read in rhp.ts);
//   - the cover table "Details of the selling shareholders, offer for sale and weighted average
//     cost of acquisition", which lists at most ten sellers and refers to the full list;
//   - the table of average cost of acquisition in the capital structure section (every seller).
// A cost is matched to a seller by name, never by a figure that two sellers may share.

import type { Line, ParsedPage } from '../types';
import { assignHeadings, Band, bandsOf, inBand } from './columns';
import { intOf } from './common';
import { decideLayouts, joinWrapped, Run } from './rowLayout';

const MARK = String.raw`[*#^@&$†‡]`;
/** a cost of acquisition per share as printed: a figure, "Nil", "Negligible", "N.A." or a dash */
const COST = new RegExp(String.raw`^(?:Nil|Negligible|N\.?\s?A\.?|[-–—]|₹?\s?\d[\d,]*(?:\.\d+)?)${MARK}*$`, 'i');
/** the first words of a footnote: "(1)As certified ...", "^ Nil corresponds ...", a mark on its own */
const FOOTNOTE = new RegExp(String.raw`^(?:\(\d{1,2}\)|${MARK}+)(?:\s|$|[A-Z])`);

/** A name as a key: letters and digits only, so case, spacing, footnote marks and punctuation do not matter. */
export function nameKey(name: string): string {
  return name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/** A printed name or figure without the footnote marks that follow it. */
export function stripMarks(s: string): string {
  return s
    .replace(new RegExp(String.raw`(?:\s*(?:${MARK}|\(\d\)))+\s*$`), '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Whether two printed costs are the same figure ("33.91" and "33.91", "Nil" and "Nil^"). */
export function sameCost(a: string, b: string): boolean {
  const x = stripMarks(a).replace(/^₹\s?/, '');
  const y = stripMarks(b).replace(/^₹\s?/, '');
  const nx = Number(x.replace(/,/g, ''));
  const ny = Number(y.replace(/,/g, ''));
  if (x !== '' && y !== '' && Number.isFinite(nx) && Number.isFinite(ny)) return Math.abs(nx - ny) < 0.005;
  return x.toLowerCase().replace(/[.\s]/g, '') === y.toLowerCase().replace(/[.\s]/g, '');
}

const last = <T>(a: T[]): T => a[a.length - 1];

// ---------------------------------------------------------------------------
// Cover table
// ---------------------------------------------------------------------------

export interface CoverSeller {
  /** as printed, without footnote marks */
  name: string;
  /** as printed ("Promoter Group Selling Shareholder") */
  type: string;
  /** Promoter, Promoter group, Investor, Other, or the printed type */
  category: string;
  /** shares offered, when the table states a count */
  shares: number | null;
  /** the size of the sale as an amount ("₹12,000 million"), when the table states one */
  amount: string | null;
  /** cost of acquisition per share as printed: a figure, "Nil" or "Negligible" */
  cost: string | null;
}

export interface CoverSellers {
  /** The page the table goes on to, where it runs over the foot of its first page. */
  continuedOn?: number;
  rows: CoverSeller[];
  page: ParsedPage;
  lines: Line[];
  /** the cover says the complete list of selling shareholders is elsewhere in the document */
  partial: boolean;
  doubts: string[];
}

const COVER_HEADING = /^DETAILS OF (?:THE )?(?:OFFER FOR SALE\b|(?:(?:PROMOTER|INVESTOR|OTHER|CORPORATE|INDIVIDUAL)(?: GROUP)? )?SELLING SHAREHOLDERS?\b)/i;
/** a cell that starts the "type" column, whole or as one of the words it wraps into */
const TYPE_CELL = /^(?:(?:(?:Promoter(?:\s+Group)?|Investor|Other|Corporate|Individual|Institutional)\s+)?Selling(?:\s+Shareholders?)?\b|(?:Promoter(?:\s+Group)?|Investor|Other)$|Shareholders?$)/i;
const TYPE_WORDS = /^(?:(?:Promoter|Group|Investor|Other|Corporate|Individual|Institutional|Selling|Shareholders?)\s*)+$/i;
/** the start of the "number of shares offered" text: "Up to 580,000 Equity Shares", "[●] Equity Shares" */
const SHARES_START = /(?:Up ?to\s+(?:\d[\d,]*|\[\s*[●•]?\s*\])|\[\s*[●•]?\s*\])\s*Equity\s+Shares/i;
/** a cell that ends in words of the "type" column after other text: "Northlight Capital Private Promoter" */
const TYPE_TAIL = /^(.*?\S)\s+((?:(?:Promoter|Group|Investor|Other|Corporate|Individual|Institutional|Selling|Shareholders?)\s*)+)$/i;
/** a cell made only of the words of the table's column headings */
const COVER_HEADING_CELL = /^[\s/().,*#^@&$†‡₹\d]*(?:(?:name|of|the|selling|shareholders?|type|category|maximum|number|no|sr|equity|shares?|offered|amount|aggregate|weighted|average|cost|acquisition|per|in|on|fully|diluted|basis|face|value|each|million|crores?|lakhs?|rs|and)[\s/().,*#^@&$†‡₹\d]*)*$/i;
/** column headings that name a count of shares offered and no amount: a bare figure in that column is the count */
const COUNT_HEADING = /\b(?:no\.?|number)\s+of\s+(?:the\s+)?(?:offered\s+)?equity\s+shares\b/i;

function categoryOf(type: string): string {
  if (/Promoter\s+Group/i.test(type)) return 'Promoter group';
  if (/Promoter/i.test(type)) return 'Promoter';
  if (/Investor/i.test(type)) return 'Investor';
  if (/Other/i.test(type)) return 'Other';
  const rest = type
    .replace(/\bSelling\b|\bShareholders?\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return rest || 'Selling shareholder';
}

/**
 * The cover table of selling shareholders: name, type, shares offered (or the amount, where the
 * count is left blank) and cost of acquisition. Null when the cover has no such table, or says it
 * is not applicable.
 */
/** A line that is only a footnote mark: the raised mark of a name, or the start of a footnote. */
const LONE_MARK = new RegExp(String.raw`^${MARK}+$`);

export function readCoverSellers(pages: ParsedPage[]): CoverSellers | null {
  for (let pi = 0; pi < pages.length; pi++) {
    const page = pages[pi];
    let L = page.lines;
    const h = L.findIndex((l) => COVER_HEADING.test(l.text.trim()));
    if (h < 0) continue;
    if (/NOT APPLICABLE/i.test(`${L[h].text} ${L[h + 1]?.text ?? ''}`)) return null;

    // a row's figure line ends in its cost of acquisition, in the right-hand part of the page
    const isValue = (ln: Line) => {
      const c = last(ln.cells);
      return COST.test(c.text.trim()) && c.x0 > page.width * 0.55 && (ln.cells.length >= 2 || !/^[-–—]$/.test(c.text.trim()));
    };
    let first = -1;
    for (let i = h + 1; i < Math.min(L.length, h + 14); i++) {
      if (isValue(L[i])) {
        first = i;
        break;
      }
    }
    if (first < 0) return null;

    // the name column ends where the type column starts
    const scan = L.slice(first, Math.min(L.length, first + 60));
    const typeStarts = scan.filter(isValue).flatMap((ln) => ln.cells.filter((c) => TYPE_CELL.test(c.text.trim())).slice(0, 1).map((c) => c.x0));
    const shareStarts = scan.flatMap((ln) => ln.cells.filter((c) => SHARES_START.test(c.text) && SHARES_START.exec(c.text)!.index === 0).map((c) => c.x0));
    const midLeft = typeStarts.length ? Math.min(...typeStarts) : shareStarts.length ? Math.min(...shareStarts) : null;
    if (midLeft === null) return null;
    // A name that runs up to the type column comes out as one cell with the first words of the type
    // ("Northlight Capital Private Promoter" over "Limited" and "Selling Shareholder"). Where other
    // rows show where the type column starts, such a cell is cut back into its two parts.
    if (typeStarts.length) {
      const straddles = (c: { x0: number; x1: number; text: string }) => c.x0 < midLeft - 10 && c.x1 > midLeft + 4 && TYPE_TAIL.test(c.text.trim());
      L = L.map((ln, i) => {
        if (i <= h || !ln.cells.some(straddles)) return ln;
        const cells = ln.cells.flatMap((c) => {
          if (!straddles(c)) return [c];
          const m = TYPE_TAIL.exec(c.text.trim())!;
          return [{ ...c, text: m[1], x1: midLeft - 2 }, { ...c, text: m[2].trim(), x0: midLeft }];
        });
        return { ...ln, cells };
      });
    }
    const nameRight = midLeft - 1;
    const sharesX = shareStarts.length ? Math.min(...shareStarts) : Infinity;
    const isName = (c: { x1: number }) => c.x1 <= nameRight;

    // the table ends at its footnotes, at the next heading of the cover, or at a sentence
    const isEnd = (ln: Line) => {
      const t = ln.text.trim();
      if (FOOTNOTE.test(t) && !isValue(ln)) return true;
      if (ln.cells.length === 1 && t.length > 90) return true;
      return ln.cells.length === 1 && !isName(ln.cells[0]) && t === t.toUpperCase() && t.split(/\s+/).length >= 3 && /[A-Z]{3}/.test(t);
    };
    // a mark on a line of its own just above a row's figure line is the raised mark of that row's
    // name ("*" over "JV4 Investor Selling Shareholder Up to ..."), not the start of the footnotes
    const raisedMark = (lines: Line[], i: number) => LONE_MARK.test(lines[i].text.trim()) && i + 1 < lines.length && isValue(lines[i + 1]);
    const endOf = (lines: Line[], from: number, limit: number) => {
      let e = from;
      while (e < lines.length && e < limit && !(isEnd(lines[e]) && !raisedMark(lines, e))) e++;
      return e;
    };
    let end = endOf(L, first + 1, first + 60);
    // A table that runs to the foot of the page goes on at the top of the next one, down to its
    // footnotes: those lines are read as part of it, placed under the last line of this page.
    const ownLines = L.length;
    const next = pages[pi + 1]?.lines ?? [];
    if (end === L.length && next.length) {
      const stop = endOf(next, 0, 60);
      if (next.slice(0, Math.min(stop, 4)).some(isValue)) {
        const gap = L.length > 1 ? Math.max(8, Math.abs(L[L.length - 2].y - L[L.length - 1].y)) : 11;
        const shift = next[0].y - (L[L.length - 1].y - gap);
        L = [...L, ...next.slice(0, stop).map((l) => ({ ...l, y: l.y - shift }))];
        end = L.length;
      }
    }

    // lines of the first row's own text above its figure line (the rest above it is column headings)
    let top = first;
    while (top - 1 > h && first - top < 3 && !L[top - 1].cells.every((c) => COVER_HEADING_CELL.test(c.text.trim())) && !COVER_HEADING.test(L[top - 1].text.trim())) top--;

    const values: number[] = [];
    for (let i = first; i < end; i++) if (isValue(L[i])) values.push(i);
    const textLines = (a: number, b: number) => {
      const out: number[] = [];
      for (let i = a; i < b; i++) if (!values.includes(i) && !raisedMark(L, i)) out.push(i);
      return out;
    };
    const mid = (i: number) => {
      const cells = L[i].cells.filter((c) => !isName(c));
      return values.includes(i) ? cells.slice(0, -1) : cells;
    };
    // where every figure line starts its own "Up to N Equity Shares" text, a line that carries that
    // text on can only belong to the row above it
    const startsOwn = values.every((v) => mid(v).some((c) => SHARES_START.test(c.text)));
    // the column headings name the number of equity shares offered (and no amount): a bare figure there is that number
    const headings = L.slice(h + 1, top).map((l) => l.text).join(' ');
    const countColumn = COUNT_HEADING.test(headings) && !/\b(?:amount|aggregat\w*)\b/i.test(headings);
    const run: Run = {
      values,
      frag: values.map((v) => L[v].cells.some(isName)),
      pre: textLines(top, first),
      between: values.slice(0, -1).map((v, r) => textLines(v + 1, values[r + 1])),
      post: textLines(last(values) + 1, end),
      y: (i) => L[i].y,
      belowOnly: startsOwn ? new Set(textLines(top, end).filter((i) => mid(i).length > 0)) : undefined,
    };
    const { rowsOf, doubt } = decideLayouts([run], true)[0];
    const doubts: string[] = [];
    if (doubt === 'two-layouts') doubts.push('The lines of the cover table of selling shareholders fit more than one row layout, and the spacing does not settle which');
    if (doubt === 'no-layout') doubts.push('The lines of the cover table of selling shareholders do not fit a regular row layout; each line was given to the nearest row');

    const rows: CoverSeller[] = values.map((v, r) => {
      const order = [...rowsOf[r].above, v, ...rowsOf[r].below];
      const name = stripMarks(joinWrapped(order.map((i) => L[i].cells.filter(isName).map((c) => c.text.trim()).join(' '))));
      const typeParts: string[] = [];
      const shareParts: string[] = [];
      for (const i of order)
        for (const c of mid(i)) {
          const t = c.text.trim();
          const m = SHARES_START.exec(t);
          if (m) {
            // "Promoter Selling Shareholder Up to 580,000 Equity Shares of face value" in one cell
            if (m.index > 0) typeParts.push(t.slice(0, m.index).trim());
            shareParts.push(t.slice(m.index));
          } else if (TYPE_WORDS.test(t)) typeParts.push(t);
          else if (c.x0 >= sharesX - 15 || sharesX === Infinity) shareParts.push(t);
          else typeParts.push(t);
        }
      const type = typeParts.join(' ').replace(/\s+/g, ' ').trim();
      const sharesText = shareParts.join(' ').replace(/\s+/g, ' ');
      const sm = /(?:Up ?to\s+)?(\d[\d,]*)\s+Equity\s+Shares/i.exec(sharesText) ?? (countColumn ? /^(?:Up ?to\s+)?(\d{1,3}(?:,\d{2,3})+|\d+)$/i.exec(sharesText.trim()) : null);
      const am = /aggregating\s+(?:up\s*)?to\s+(₹\s?\d[\d,]*(?:\.\d+)?\s*(?:million|crores?|lakhs?))/i.exec(sharesText);
      const cost = stripMarks(last(L[v].cells).text);
      return {
        name,
        type,
        category: categoryOf(type),
        shares: sm ? intOf(sm[1]) : null,
        amount: am ? am[1].replace(/₹\s+/, '₹') : null,
        cost: /^[-–—]$/.test(cost) ? null : cost,
      };
    });
    if (rows.some((r) => !r.name)) doubts.push('A row of the cover table of selling shareholders has no name');
    if (rows.some((r) => !TYPE_WORDS.test(r.type))) doubts.push('The type of a selling shareholder on the cover table did not read as a type; its name may be cut short');

    // "For the complete list of the Selling Shareholders and their details, see ..."
    const continued = L.length > ownLines;
    const after = (continued ? next.slice(L.length - ownLines, L.length - ownLines + 12) : [...L.slice(end), ...next.slice(0, 6)]).map((l) => l.text).join(' ');
    return {
      rows,
      page,
      // the lines on the page of the heading (the place the value is cited at)
      lines: L.slice(Math.min(top, first), Math.min(end, ownLines)),
      partial: /complete list of (?:the )?selling shareholders/i.test(after),
      doubts,
      ...(continued ? { continuedOn: pages[pi + 1].pageNo } : {}),
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Table of average cost of acquisition (capital structure)
// ---------------------------------------------------------------------------

export interface CostRow {
  /** as printed, without footnote marks */
  name: string;
  key: string;
  /** cost of acquisition per share as printed; null when the row has none or more than one */
  cost: string | null;
}

export interface CostTable {
  rows: CostRow[];
  page: ParsedPage;
  lines: Line[];
  /** heading of the cost column as printed */
  heading: string;
  doubts: string[];
}

const SERIAL = /^\(?(\d{1,3})[.)]?$/;
const GROUP_LINE = new RegExp(String.raw`^(?:Promoters?(?:\s+Group)?|(?:(?:Promoter|Investor|Other|Corporate|Individual)(?:\s+Group)?\s+)?Selling\s+Shareholders?|Investors?|Others?)[\s:]*${MARK}*$`, 'i');

function readCostTableAt(page: ParsedPage, start: number): CostTable | null {
  const L = page.lines;
  const isFig = (t: string) => COST.test(t.trim());
  // column headings: the lines before the first row
  let first = -1;
  for (let i = start; i < Math.min(L.length, start + 16); i++) {
    const cells = L[i].cells;
    if (cells.length === 1 && cells[0].text.trim().length >= 70) return null; // a sentence, not a table
    const serial = SERIAL.exec(cells[0].text.trim());
    if ((serial && +serial[1] === 1 && cells.length >= 2) || cells.filter((c) => isFig(c.text)).length >= 2 || (cells.length >= 2 && isFig(last(cells).text) && /[A-Za-z]{3}/.test(cells[0].text) && !GROUP_LINE.test(cells[0].text.trim()) && i > start)) {
      first = i;
      break;
    }
  }
  if (first < 0 || first === start) return null;
  const serialTable = SERIAL.test(L[first].cells[0].text.trim()) && L[first].cells.length >= 2;
  const serialX = L[first].cells[0].x0;

  // the table ends at its footnotes, a sentence, a wide gap or the end of the page
  let end = first + 1;
  for (; end < L.length; end++) {
    const ln = L[end];
    const t = ln.text.trim();
    if (L[end - 1].y - ln.y > 26) break;
    if (ln.cells.length <= 2 && FOOTNOTE.test(t) && !isFig(t)) break;
    if (/^(?:Notes?|Source)\b/i.test(t)) break;
    if (ln.cells.some((c) => c.text.trim().length >= 80)) break;
    if (ln.cells.length === 1 && /^\d{1,3}$/.test(t) && end >= L.length - 2) break; // the page number
  }

  // rows start at the serial numbers, counted on from 1; without a serial column, at each line with figures
  const values: number[] = [];
  const groups: number[] = [];
  let next = 1;
  for (let i = first; i < end; i++) {
    const cells = L[i].cells;
    if (cells.length === 1 && GROUP_LINE.test(cells[0].text.trim())) {
      groups.push(i);
      continue;
    }
    if (serialTable) {
      const m = SERIAL.exec(cells[0].text.trim());
      if (m && +m[1] === next && Math.abs(cells[0].x0 - serialX) <= 8) {
        values.push(i);
        next++;
      }
    } else if (cells.some((c) => isFig(c.text))) values.push(i);
  }
  if (!values.length) return null;
  const figCells = (i: number) => L[i].cells.filter((c, k) => isFig(c.text) && !(serialTable && k === 0 && values.includes(i)));

  // figure columns: where the figures stand; each heading cell goes to the column it is centred on
  const bands: Band[] = bandsOf(
    Array.from({ length: end - first }, (_, k) => first + k)
      .filter((i) => !groups.includes(i))
      .flatMap((i) => figCells(i)),
  );
  if (!bands.length) return null;
  assignHeadings(bands, L.slice(start, first));
  const costBands = bands.filter((b) => {
    const t = b.head.join(' ');
    return /cost\s+of\s+acquisition|\bWACA\b/i.test(t) && !/\b(?:last|preceding|past|times)\b/i.test(t);
  });
  if (costBands.length !== 1) return null;
  const costBand = costBands[0];
  const nameRight = bands[0].x0 - 1;

  // rows of one group form a run; the lines between the row starts are the rest of their rows
  const bounds = [first - 1, ...groups, end];
  const runs: { run: Run; rows: number[] }[] = [];
  for (let g = 0; g + 1 < bounds.length; g++) {
    const vs = values.filter((v) => v > bounds[g] && v < bounds[g + 1]);
    if (!vs.length) continue;
    const between = (a: number, b: number) => {
      const out: number[] = [];
      for (let i = a; i < b; i++) out.push(i);
      return out;
    };
    runs.push({
      rows: vs,
      run: {
        values: vs,
        frag: vs.map((v) => L[v].cells.some((c, k) => c.x1 <= nameRight && !(serialTable && k === 0))),
        pre: between(bounds[g] + 1, vs[0]),
        between: vs.slice(0, -1).map((v, r) => between(v + 1, vs[r + 1])),
        post: between(last(vs) + 1, bounds[g + 1]),
        y: (i) => L[i].y,
      },
    });
  }
  const decided = decideLayouts(runs.map((x) => x.run), true);
  const doubts: string[] = [];
  const rows: CostRow[] = [];
  runs.forEach(({ rows: vs }, k) => {
    const { rowsOf, doubt } = decided[k];
    if (doubt) doubts.push('The rows of the table of average cost of acquisition do not fit one regular layout');
    vs.forEach((v, r) => {
      const order = [...rowsOf[r].above, v, ...rowsOf[r].below];
      const name = stripMarks(
        joinWrapped(
          order.map((i) =>
            L[i].cells
              .filter((c, j) => c.x1 <= nameRight && !(serialTable && i === v && j === 0))
              .map((c) => c.text.trim())
              .join(' '),
          ),
        ),
      );
      const costs = order.flatMap((i) => figCells(i).filter((c) => inBand(c, costBand))).map((c) => stripMarks(c.text));
      if (name) rows.push({ name, key: nameKey(name), cost: costs.length === 1 && !/^[-–—]$/.test(costs[0]) ? costs[0] : null });
    });
  });
  if (!rows.length) return null;
  return { rows, page, lines: L.slice(start, end), heading: costBand.head.join(' ').replace(/\s+/g, ' '), doubts };
}

/**
 * Every table in the given pages that lists holders with their average cost of acquisition per
 * share. A table is taken only when exactly one of its figure columns is headed as a cost of
 * acquisition for the whole holding (not "acquired in the last one year").
 */
export function readCostTables(pages: ParsedPage[]): CostTable[] {
  const out: CostTable[] = [];
  for (const page of pages) {
    const L = page.lines;
    let from = 0;
    for (let i = 0; i < L.length; i++) {
      if (i < from) continue;
      const two = `${L[i].text} ${L[i + 1]?.text ?? ''}`;
      if (!/average cost of acquisition/i.test(L[i].text) || !/Promoters?|Selling Shareholders?/i.test(two)) continue;
      // the table follows the sentence that introduces it ("... is as set forth below:"), else the heading
      let start = i + 1;
      for (let j = i; j < Math.min(L.length, i + 8); j++) {
        if (/:\s*$/.test(L[j].text)) {
          start = j + 1;
          break;
        }
      }
      const table = readCostTableAt(page, start);
      if (table) {
        out.push(table);
        from = L.indexOf(last(table.lines)) + 1;
      }
    }
  }
  return out;
}

// Use of the fresh issue proceeds: the table under "Utilisation of Net Proceeds" in the objects
// section, one row per object with the amount to be spent on it. Amounts the offer document
// leaves blank ([●]) stay blank; "Upto 1800.00" keeps its "up to".

import type { Line, ParsedPage } from '../types';
import { parseNumber } from '../util/numbers';
import { assignHeadings, bandsOf, inBand, isRaisedMark } from './columns';
import { decideLayouts, joinWrapped, Run } from './rowLayout';

export interface ProceedsRow {
  object: string;
  /** in the table's unit; null where the document leaves the amount blank */
  amount: number | null;
  /** the amount is printed as a ceiling ("Upto 1800.00") */
  upTo: boolean;
}

export interface ProceedsTable {
  rows: ProceedsRow[];
  /** unit of the amounts as the table states it */
  unit: 'million' | 'crore' | 'lakh' | null;
  /** heading of the amount column as printed */
  heading: string;
  page: ParsedPage;
  lines: Line[];
  doubts: string[];
}

const MARK = String.raw`(?:[*#^@&$†‡]|\(\d{1,2}\))`;
const AMOUNT = new RegExp(String.raw`^(?:Up\s?to\s+)?(?:₹|Rs\.?)?\s?\d[\d,]*(?:\.\d+)?${MARK}*$`, 'i');
const BLANK = new RegExp(String.raw`^(?:\[\s*[●•]?\s*\]|[-–—]|Nil)${MARK}*$`, 'i');
const FOOTNOTE = new RegExp(String.raw`^${MARK}+(?:\s|$|[A-Z])`);
/** a row number: "(i)", "2.", "a)", "3" */
const SERIAL = /^(?:\((?:[ivxlc]{1,6}|\d{1,2}|[a-z])\)|(?:[ivxlc]{1,6}|\d{1,2}|[a-z])[.)]|\d{1,2})$/i;
const HEADING = /^(?:\(?[\dA-Za-z]{1,3}[.)]\s*)?(?:(?:Proposed\s+)?(?:Schedule\s+of\s+(?:implementation\s+and\s+)?)?(?:Utili[sz]ation|Use|Deployment)\s+(?:and\s+deployment\s+)?of\s+(?:the\s+)?(?:(?:Net|Issue|Offer|Gross|Fresh|Issue\/Offer|Fresh\s+Issue\/Offer)\s+){0,3}Proceeds(?:\s+and\s+Schedule\s+of\s+Deployment)?|Requirements?\s+of\s+funds(?:\s+and\s+utili[sz]ation\s+of\s+(?:the\s+)?Net\s+Proceeds)?)\s*:?$/i;
const FIRST_COLUMN = /^(?:Particulars?|Objects?|Purpose|Details|Description)\b/i;
const TOTAL = /^(?:Grand\s+)?Total\b|^(?:Net|Gross)\s+Proceeds\b/i;

function unitIn(text: string): ProceedsTable['unit'] {
  const m = /(?:₹|Rs\.?|INR)\s*(?:in\s+)?(million|crore|lakh)s?\b|\bin\s+(?:₹|Rs\.?|INR)?\s*(million|crore|lakh)s?\b/i.exec(text);
  return m ? ((m[1] ?? m[2]).toLowerCase() as ProceedsTable['unit']) : null;
}

function readAt(page: ParsedPage, heading: Line, nextPage?: ParsedPage): ProceedsTable | null {
  // a footnote mark raised beside a word is not a line of the table
  let L = page.lines.filter((_, i) => !isRaisedMark(page.lines, i));
  let h = L.indexOf(heading);
  // column headings: from the line that names the first column to the first line with an amount
  let head = -1;
  for (let i = h + 1; i < Math.min(L.length, h + 14); i++) {
    if (L[i].cells.length >= 2 && L[i].cells.some((c) => FIRST_COLUMN.test(c.text.trim()))) {
      head = i;
      break;
    }
  }
  // If the heading sits near the bottom of its page and the table starts at the top of the next page, look there.
  let tablePage = page;
  if (head < 0 && nextPage && h >= L.length - 6) {
    const L2 = nextPage.lines.filter((_, i) => !isRaisedMark(nextPage.lines, i));
    for (let i = 0; i < Math.min(L2.length, 14); i++) {
      if (L2[i].cells.length >= 2 && L2[i].cells.some((c) => FIRST_COLUMN.test(c.text.trim()))) {
        tablePage = nextPage;
        L = L2;
        h = -1;
        head = i;
        break;
      }
    }
  }
  if (head < 0) return null;
  const isValue = (t: string) => AMOUNT.test(t.trim()) || BLANK.test(t.trim());
  // a figure that leads a line with text after it is a serial number, not an amount
  const valueCells = (ln: Line) => ln.cells.filter((c, k) => isValue(c.text) && !(k === 0 && ln.cells.slice(1).some((x) => !isValue(x.text))));
  let first = -1;
  for (let i = head + 1; i < Math.min(L.length, head + 14); i++) {
    if (valueCells(L[i]).length) {
      first = i;
      break;
    }
  }
  if (first < 0) return null;

  // the table ends at its total, at its footnotes or at a wide gap
  let end = first + 1;
  for (; end < L.length; end++) {
    const ln = L[end];
    const t = ln.text.trim();
    if (L[end - 1].y - ln.y > 26) break;
    if (ln.cells.length <= 2 && FOOTNOTE.test(t) && !valueCells(ln).length) break;
    if (/^(?:Notes?|Source)\b/i.test(t)) break;
  }
  const bands = bandsOf(L.slice(first, end).flatMap(valueCells));
  if (!bands.length) return null;
  assignHeadings(bands, L.slice(head, first));
  const heads = bands.map((b) => b.head.join(' ').replace(/\s+/g, ' '));
  const money = bands.map((_, k) => k).filter((k) => !/%|percent/i.test(heads[k]));
  const pick =
    money.find((k) => /net\s+proceeds/i.test(heads[k]) && /amount|fund|utili[sz]|financed|deployed/i.test(heads[k])) ??
    money.find((k) => /to\s+be\s+funded/i.test(heads[k])) ??
    money.find((k) => /amount/i.test(heads[k]) && !/expenditure|total\s+estimated\s+cost/i.test(heads[k])) ??
    money.find((k) => /amount/i.test(heads[k])) ??
    (bands.length === 1 ? 0 : -1);
  if (pick < 0) return null;
  const band = bands[pick];
  const textRight = bands[0].x0 - 1;
  const desc = (i: number) =>
    L[i].cells
      .filter((c, k) => c.x1 <= textRight && !(k === 0 && SERIAL.test(c.text.trim()) && L[i].cells.length > 1))
      .map((c) => c.text.trim())
      .join(' ');
  // text that runs across the figure columns is no longer the table; a total row ends it too
  for (let i = first; i < end; i++) {
    const across = L[i].cells.some((c) => !isValue(c.text) && c.x0 < textRight && c.x1 > bands[0].x0 + 5);
    if (across || TOTAL.test(desc(i))) {
      end = i;
      break;
    }
  }

  const values: number[] = [];
  for (let i = first; i < end; i++) if (valueCells(L[i]).some((c) => inBand(c, band))) values.push(i);
  if (!values.length) return null;
  const others = (a: number, b: number) => {
    const out: number[] = [];
    for (let i = a; i < b; i++) if (!values.includes(i)) out.push(i);
    return out;
  };
  // lines of text alone directly above the first amount are the start of the first row, not headings
  let top = first;
  while (top - 1 > head && L[top - 1].cells.every((c) => c.x1 <= textRight)) top--;
  const run: Run = {
    values,
    frag: values.map((v) => desc(v) !== ''),
    pre: others(top, first),
    between: values.slice(0, -1).map((v, r) => others(v + 1, values[r + 1])),
    post: others(values[values.length - 1] + 1, end),
    y: (i) => L[i].y,
    // a line that starts in lower case carries on a sentence, so it does not begin a row
    notFirst: new Set(Array.from({ length: end - top }, (_, k) => top + k).filter((i) => /^[a-z]/.test(desc(i)))),
  };
  const { rowsOf, doubt } = decideLayouts([run], true)[0];
  const doubts: string[] = [];
  if (doubt) doubts.push('The lines of the table of the use of proceeds do not fit one regular row layout; an object may have part of the next object\'s text');

  const rows: ProceedsRow[] = values.map((v, r) => {
    const order = [...rowsOf[r].above, v, ...rowsOf[r].below];
    const object = joinWrapped(order.map(desc))
      .replace(new RegExp(String.raw`\s*${MARK}+\s*$`), '')
      .replace(/[;,]?\s*(?:\band\b)?\s*$/i, '')
      .replace(new RegExp(String.raw`\s*${MARK}+\s*$`), '')
      .trim();
    const cell = valueCells(L[v]).filter((c) => inBand(c, band))[0].text.trim();
    const upTo = /^Up\s?to\b/i.test(cell);
    const amount = BLANK.test(cell) ? null : parseNumber(cell.replace(/^Up\s?to\s+/i, '').replace(/^(?:₹|Rs\.?)\s?/i, '').replace(new RegExp(`${MARK}+$`), '')).value;
    return { object, amount, upTo };
  });
  if (rows.some((r) => !r.object)) doubts.push('A row of the table of the use of proceeds has no description');
  const named = rows.filter((r) => r.object);
  if (!named.length) return null;
  const unit = unitIn(heads[pick]) ?? unitIn(L.slice(h + 1, first).map((l) => l.text).join(' ')) ?? (tablePage !== page ? unitIn(page.lines.slice(-6).map((l) => l.text).join(' ')) : null);
  return { rows: named, unit, heading: heads[pick], page: tablePage, lines: L.slice(head, end), doubts };
}

/** The first table of objects and amounts under a "Utilisation of Net Proceeds" heading in the given pages. */
export function readProceedsTable(pages: ParsedPage[]): ProceedsTable | null {
  for (let pi = 0; pi < pages.length; pi++) {
    const page = pages[pi];
    for (const ln of page.lines) {
      if (ln.cells.length > 2 || ln.text.length > 90 || !HEADING.test(ln.text.trim())) continue;
      const table = readAt(page, ln, pages[pi + 1]);
      // the table that takes the expenses off the gross proceeds is not the one of the objects
      if (table && !table.rows.some((r) => /^\(?less\b|\bgross\s+proceeds\b/i.test(r.object))) return table;
    }
  }
  return null;
}

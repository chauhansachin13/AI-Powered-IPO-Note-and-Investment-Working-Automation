// The summary of contingent liabilities, as a table: the items an offer document lists in
// "Summary of Contingent Liabilities" with their amounts, in the one column of the latest date or
// in a column for each period.
//
// The columns are taken from the figures of the rows (a column is where the rows print their
// amounts) and every heading cell goes to the column whose figures, or labels, it stands nearest
// to. A label may wrap, a line of its own may head the items under it ("Claims against the Company
// not acknowledged as debt"), and the figures of a row may be printed a few points below its label
// (a line of figures alone): such a line fills the columns its row left empty. Every amount is kept
// as printed; the note shows the table, it never adds it up.

import type { Cell, Line, ParsedPage } from '../types';
import { findDates } from '../util/dates';

/** an amount of the table, or a nil mark, with any footnote marks */
const AMOUNT = /^\(?(?:nil|n\.?\s?a\.?|[-–—]|\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?)\)?\s*%?\s*(?:[#*$@^†‡]+|\(\d\))*$/i;
const SCALE_LINE = /^\(?\s*(?:amount\s+)?(?:₹|rs\.?|inr)?\s*in\s+(?:₹\s*)?(?:lakhs?|millions?|crores?|thousands?)\s*\)?$/i;
const MARKS_ONLY = /^(?:\(\d{1,2}\)|[#*$@^†‡]+)$/;
/** a label that cannot end there: its next line goes on with it */
const OPEN_END = /(?:\b(?:the|of|and|or|not|to|for|in|on|by|with|its|our|a|an|as|at|from|under|towards|against)|[/,&(-])$/i;

/** an item of a list ("(a) claims against ...", "II. Commitments"): never the rest of the line above */
const LIST_ITEM = /^(?:\((?:[a-z]|[ivx]{1,4}|\d{1,2})\)|(?:[ivx]{1,4}|[A-Z]|\d{1,2})[.)])\s/i;

const center = (c: Cell) => (c.x0 + c.x1) / 2;
const isPageNumber = (l: Line) => l.cells.length === 1 && /^(?:page\s*)?\d{1,4}$/i.test(l.text.trim());

/** A line split into its label and the amounts printed after it (the longest run of amounts at its end). */
function split(l: Line): { label: Cell[]; amounts: Cell[] } {
  let i = l.cells.length;
  while (i > 0 && AMOUNT.test(l.cells[i - 1].text.trim())) i--;
  return { label: l.cells.slice(0, i), amounts: l.cells.slice(i) };
}

export interface ContingentTable {
  columns: string[];
  rows: string[][];
  doubts: string[];
  unit: string | null;
}

/**
 * The heading of the summary ("Summary of Contingent Liabilities", "Contingent liabilities"): a
 * short line of its own, not a sentence and not an entry of a contents list.
 */
export function isContingentHeading(l: Line): boolean {
  const t = l.text.trim();
  const m = /^(?:[A-Z]\.|\d{1,2}\.|[IVX]{1,4}\.)?\s*(?:summary\s+(?:statement\s+)?of\s+(?:the\s+)?)?contingent\s+liabilit(?:y|ies)(?:\s+(?:and|&)\s+commitments)?\b(.*)$/i.exec(t);
  // a line of a contents list: dot leaders, or a page number at the end
  if (!m || /\.{4,}/.test(t)) return false;
  // what may follow the words: a unit ("(Rs. in million)", "₹ in lakhs"), a date or dates ("as at
  // March 31, 2026"), a colon. Anything else (", if they materialise, ...") is a sentence.
  let rest = m[1]
    .replace(/\([^()]{0,40}\)/g, ' ')
    .replace(/(?:(?:₹|rs\.?|inr)\s*)?in\s+(?:(?:₹|rs\.?|inr)\s*)?(?:lakhs?|millions?|crores?|thousands?)/gi, ' ')
    // words that go with such a heading: "not provided for (in respect of)", "and capital commitments",
    // "as restated", "are as follows", "are given below"
    .replace(/\bnot\s+provided\s+for(?:\s+in\s+respect\s+of)?|\b(?:and|&)\s+(?:capital\s+|other\s+)?commitments|\bas\s+restated|\b(?:is|are)\s+(?:as\s+follows|given\s+below|set\s+out\s+below)/gi, ' ');
  const dates = [...findDates(rest).map((d) => d.raw), ...(rest.match(/\b\d{1,2}[./-]\d{1,2}[./-](?:\d{4}|\d{2})\b/g) ?? [])];
  for (const d of dates) rest = rest.replace(d, ' ');
  rest = rest.replace(/\bas\s+(?:at|on|of)\b|\band\b|[:,;–—-]/gi, ' ');
  // years left after a date ("March 31, 2026, 2025 and 2024")
  if (dates.length) rest = rest.replace(/\b(?:19|20)\d{2}\b/g, ' ');
  return rest.trim() === '';
}

/** The table of contingent liabilities under its heading on a page, read as printed; null where the page has no such heading or table. */
export function readContingentTable(page: ParsedPage): ContingentTable | null {
  const all = page.lines.filter((l) => !isPageNumber(l));
  // the table is read from its heading down: a page may print another table above it
  const h = all.findIndex(isContingentHeading);
  if (h < 0) return null;
  const lines = all.slice(h);
  // the rows: a label at the left with amounts after it
  const isRow = (l: Line) => {
    const s = split(l);
    return s.label.length > 0 && s.amounts.length > 0 && /[A-Za-z]{3}/.test(s.label.map((c) => c.text).join(' '));
  };
  const f = lines.findIndex(isRow);
  if (f < 0) return null;
  // the columns: where the lines with the most amounts print them (a row may print some of its
  // amounts on a line below its label, so the count of a row alone may fall short)
  const firstRows = lines.slice(f, f + 30).filter(isRow).map(split);
  const withAmounts = lines.slice(f, f + 30).map(split).filter((r) => r.amounts.length);
  const k = Math.max(...withAmounts.map((r) => r.amounts.length));
  const full = withAmounts.filter((r) => r.amounts.length === k);
  const median = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  const centers = Array.from({ length: k }, (_, j) => median(full.map((r) => center(r.amounts[j]))));
  const labelCenter = median(firstRows.map((r) => (r.label[0].x0 + r.label[r.label.length - 1].x1) / 2));
  const firstAmountX = Math.min(...full.map((r) => r.amounts[0].x0));
  const nearest = (x: number) => centers.reduce((b, c, j) => (Math.abs(c - x) < Math.abs(centers[b] - x) ? j : b), 0);

  let unit: string | null = null;
  // the last line of headings: one with words over the amounts; the lines of words after it, at
  // the labels, head the first items ("I. Contingent liabilities")
  const overAmounts = (l: Line) => l.cells.some((c) => Math.abs(center(c) - centers[nearest(center(c))]) < Math.abs(center(c) - labelCenter));
  let lastHead = -1;
  for (let i = 0; i < f; i++) if (overAmounts(lines[i]) && !SCALE_LINE.test(lines[i].text.trim())) lastHead = i;

  // the body
  const rows: { label: string; amounts: (string | null)[]; y: number }[] = [];
  const doubts: string[] = [];
  if (lastHead >= 0)
    for (const l of lines.slice(lastHead + 1, f)) {
      const t = l.text.trim();
      if (SCALE_LINE.test(t)) unit = t;
      else if (l.cells.length === 1 && !MARKS_ONLY.test(t) && t.length <= 90) rows.push({ label: t, amounts: Array(k).fill(null), y: l.y });
    }
  for (let i = f; i < lines.length; i++) {
    const l = lines[i];
    const text = l.text.trim();
    if (MARKS_ONLY.test(text)) continue;
    const s = split(l);
    const prev = rows[rows.length - 1];
    // a line of amounts alone, a few points below its row: it fills the columns the row left empty;
    // one that fills every column on its own is a row without a label (a total)
    if (!s.label.length && s.amounts.length) {
      const cols = s.amounts.map((c) => nearest(center(c)));
      if (prev && Math.abs(prev.y - l.y) <= 1.2 * Math.max(8, l.h) && cols.every((j) => prev.amounts[j] === null) && new Set(cols).size === cols.length) {
        s.amounts.forEach((c, n) => (prev.amounts[cols[n]] = c.text.trim()));
        continue;
      }
      if (s.amounts.length === k && new Set(cols).size === k) {
        rows.push({ label: '(no label printed)', amounts: s.amounts.map((c) => c.text.trim()), y: l.y });
        continue;
      }
      break;
    }
    if (s.label.length && s.amounts.length) {
      if (s.label.some((c) => c.x1 > firstAmountX - 4)) break;
      const amounts: (string | null)[] = Array(k).fill(null);
      for (const c of s.amounts) amounts[nearest(center(c))] = c.text.trim();
      const label = s.label.map((c) => c.text.trim()).join(' ');
      // the second line of an item whose amounts stand there ("(a) estimated amount of contracts
      // remaining" / "to be executed on capital account ... 688.26")
      if (prev && prev.amounts.every((a) => a === null) && (/^[a-z]/.test(label) || OPEN_END.test(prev.label)) && !LIST_ITEM.test(label)) {
        prev.label = `${prev.label} ${label}`;
        prev.amounts = amounts;
        prev.y = l.y;
        continue;
      }
      rows.push({ label, amounts, y: l.y });
      continue;
    }
    // a line of words: the rest of the label above it, or a heading of the items below it
    if (l.cells.length > 1 || l.x0 > labelCenter + 40) break;
    if (prev && !LIST_ITEM.test(text) && (/^[a-z(]/.test(text) || OPEN_END.test(prev.label))) {
      prev.label = `${prev.label} ${text}`;
      continue;
    }
    if (/^(?:notes?\b|for (?:further|more|a detailed)|\*|#)/i.test(text) || text.length > 90) break;
    rows.push({ label: text, amounts: Array(k).fill(null), y: l.y });
  }
  // a heading row with nothing under it is not part of the table
  while (rows.length && rows[rows.length - 1].amounts.every((a) => a === null)) rows.pop();
  if (!rows.some((r) => r.amounts.some((a) => a !== null))) return null;

  // the headings: the lines between the chapter's title (and its intro) and the first row
  const parts: string[][] = Array.from({ length: k + 1 }, () => []);
  for (const l of lines.slice(0, lastHead + 1)) {
    const t = l.text.trim();
    if (SCALE_LINE.test(t)) {
      unit = t;
      continue;
    }
    if (/CONTINGENT LIABILIT/.test(t) || (l.cells.length === 1 && t.length > 60) || /[.:;]$/.test(t)) continue;
    for (const c of l.cells) {
      const j = nearest(center(c));
      parts[Math.abs(center(c) - labelCenter) < Math.abs(center(c) - centers[j]) ? 0 : j + 1].push(c.text.trim());
    }
  }
  const withUnit = (h: string) => (unit && !/₹|rs\.?|inr|lakh|million|crore|%/i.test(h) ? `${h} ${unit.startsWith('(') ? unit : `(${unit})`}` : h);
  const columns = parts.map((p, j) => (j === 0 ? p.join(' ') || 'Particulars' : withUnit(p.join(' ') || `Amount${k > 1 ? ` ${j}` : ''}`)));
  for (const r of rows) {
    const n = r.amounts.filter((a) => a !== null).length;
    if (n && n !== k) doubts.push(`Row "${r.label}" prints ${n} amounts, not ${k}: the blank cells are left blank`);
  }
  return { columns, rows: rows.map((r) => [r.label, ...r.amounts.map((a) => a ?? '')]), doubts, unit };
}

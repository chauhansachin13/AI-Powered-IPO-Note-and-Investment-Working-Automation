// The SEBI summary of outstanding litigation: the table an offer document prints (in "Summary of
// the Offer Document", in the abridged prospectus, often again in "Risk Factors") of the cases by
// and against the issuer, its subsidiaries, directors, promoters and managers, by kind of case
// (criminal, tax, statutory or regulatory, disciplinary actions against the promoters, material
// civil litigation), with the aggregate amount involved.
//
// The format is SEBI's, the layout the issuer's: the headings wrap over many lines (and words break
// over them), the parties stand in groups ("Company", "Directors") with a row of cases filed by
// them and one against them, a row's label may wrap, and the table may run onto the next page
// under its headings printed again. The reader takes the columns from the figures of the rows (a
// column is where the rows print their figures), gives every heading cell to the column it stands
// over, and keeps every figure as printed ("Nil", "NA", "7", "2,559.36", footnote marks included):
// the note shows the table, it never adds it up.

import type { Cell, Line, ParsedPage, TableValue } from '../types';
import { add, confidenceForPage, type ExtractContext } from './common';

/** the sentence or heading that introduces the table */
const INTRO = /\bsummary (?:table )?of (?:the )?outstanding litigations?\b|\boutstanding litigations?\b.{0,30}\bsummar/i;
/** a figure of the table: a count, an amount or a nil mark, with any footnote marks */
const VALUE = /^(?:nil|n\.?\s?a\.?|n\/a|\(?not applicable\)?|not quantifiable|unquantifiable|not quantified|not ascertainable|unascertainable|not ascertained|not determinable|[-–—]|(?:(?:₹|rs\.?|inr)\s*)?(?:\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?))\s*(?:[#*$@^†‡%]+|\(\d\))*$/i;
/** the words of SEBI's headings, to mend a word the layout broke over two lines ("Crimina" / "l") */
const HEADING_WORDS = new Set(
  'criminal proceedings proceeding disciplinary aggregate litigation litigations regulatory statutory exchanges exchange involved material actions action amount promoters promoter individuals entities category materiality outstanding'.split(' '),
);
/** a party of the table */
const PARTY = /\b(?:compan(?:y|ies)|subsidiar(?:y|ies)|directors?|promoters?|managerial|personnel|kmps?|smps?|management|group|issuer|entit(?:y|ies))\b/i;
/** a word a label cannot end on */
const OPEN_END = /(?:\b(?:our|the|of|and|or|other|than|by|against|key|senior|group)|[/,&(-])$/i;

interface Row {
  label: string;
  values: (string | null)[];
  page: ParsedPage;
  line: Line;
  /** figures printed, and those that stood under a column already filled */
  printed: number;
  clashes: string[];
  /** cells kept as printed that are not a count, an amount or a nil mark */
  odd: string[];
}

interface Found {
  columns: string[];
  rows: (string | number)[][];
  /** the page of each row */
  rowPages: number[];
  pages: ParsedPage[];
  first: Row;
  doubts: string[];
  unit: string | null;
}

const center = (c: Cell) => (c.x0 + c.x1) / 2;
const MARKS_ONLY = /^(?:\(\d{1,2}\)|[#*$@^†‡]+)(?:\s*(?:\(\d{1,2}\)|[#*$@^†‡]+))*$/;
const isPageNumber = (l: Line) => l.cells.length === 1 && /^(?:page\s*)?\d{1,4}$/i.test(l.text.trim());
const isProse = (l: Line) => l.cells.length === 1 && l.text.trim().length > 60;
const SCALE_LINE = /^\(?\s*(?:₹|rs\.?|inr)?\s*in\s+(?:lakhs?|millions?|crores?|thousands?)\s*\)?$/i;
const balanced = (s: string) => (s.match(/\(/g) ?? []).length <= (s.match(/\)/g) ?? []).length;
/** a party name without its footnote marks and the words in brackets: "Directors (other than our Promoters)**" -> "Directors" */
const core = (s: string) => s.replace(/\([^)]*\)?/g, ' ').replace(/[#*$@^†‡]+/g, ' ').replace(/\s+/g, ' ').trim();
/** a word of a party name, singular: "Companies" -> "company", "KMPs" -> "kmp" */
const stem = (w: string) => w.replace(/[^A-Za-z]/g, '').toLowerCase().replace(/ies$/, 'y').replace(/s$/, '');
const lastWord = (s: string) => stem(core(s).split(' ').pop() ?? '');
const names = (label: string, party: string) => core(label).split(' ').some((w) => stem(w) === lastWord(party));

/** A line of the table read as a row: its label cells, then nothing but figures. */
function asRow(l: Line, labelRight: number | null): { label: string; labelCells: Cell[]; values: Cell[] } | null {
  const i = l.cells.findIndex((c) => VALUE.test(c.text.trim()));
  if (i < 1) return null;
  const label = l.cells.slice(0, i);
  const values = l.cells.slice(i);
  if (!values.every((c) => VALUE.test(c.text.trim()))) return null;
  if (labelRight !== null && label.some((c) => center(c) > labelRight)) return null;
  const text = label.map((c) => c.text.trim()).join(' ');
  if (!/[A-Za-z]{2}/.test(text)) return null;
  return { label: text, labelCells: label, values };
}

/** Heading fragments of one column, top to bottom, with words the layout broke mended. */
function joinHeading(parts: string[]): string {
  let out = '';
  for (const p of parts) {
    const t = p.trim();
    if (!t) continue;
    const prev = /([A-Za-z]+)$/.exec(out)?.[1] ?? '';
    const next = /^([a-z]+)/.exec(t)?.[1] ?? '';
    out = prev && next && HEADING_WORDS.has((prev + next).toLowerCase()) ? out + t : out ? `${out} ${t}` : t;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** The litigation summary table that starts on one of `pages`, read as printed; null where none is found. */
export function readLitigationSummary(pages: ParsedPage[]): Found | null {
  for (let pi = 0; pi < pages.length; pi++) {
    const page = pages[pi];
    const at = page.lines.findIndex((l) => INTRO.test(l.text) && !/\.{5}/.test(l.text));
    if (at < 0) continue;
    // the intro's page and the two after it, in order (the table may run onto them)
    const seq: { l: Line; p: ParsedPage }[] = [];
    for (const p of pages.filter((q) => q.pageNo >= page.pageNo && q.pageNo <= page.pageNo + 2).sort((a, b) => a.pageNo - b.pageNo))
      for (const l of p === page ? p.lines.slice(at + 1) : p.lines) seq.push({ l, p });
    const found = readFrom(seq);
    if (found) return found;
  }
  // no such heading: many offer documents print the table only in "Risk Factors", under a sentence of
  // their own. It is known by its column headings, with a row of cases against the issuer below them
  for (const page of pages) {
    const at = page.lines.findIndex((l, i) => {
      if (!/\bcriminal\b/i.test(l.text) || isProse(l)) return false;
      const head = page.lines.slice(Math.max(0, i - 6), i + 9).filter((x) => !isProse(x)).map((x) => x.text).join(' ');
      return /\btax/i.test(head) && /\b(?:aggregate|amount)\b/i.test(head) && /\b(?:statutory|regulatory)\b/i.test(head) && page.lines.slice(i, i + 26).some((x) => /^against\b/i.test(x.text.trim()));
    });
    if (at < 0) continue;
    const from = Math.max(0, at - 6);
    const seq: { l: Line; p: ParsedPage }[] = [];
    for (const p of pages.filter((q) => q.pageNo >= page.pageNo && q.pageNo <= page.pageNo + 1).sort((a, b) => a.pageNo - b.pageNo)) for (const l of p === page ? p.lines.slice(from) : p.lines) seq.push({ l, p });
    const found = readFrom(seq);
    if (found && found.rows.some((r) => /\bagainst\b/i.test(String(r[0])))) return found;
  }
  return null;
}

/**
 * A label printed above and below its figures ("Against the" / "Nil 19 Nil NA 1 622.40" / "Company"):
 * the figures are put on the line of the label's start, and the rest of the label follows as usual.
 */
function joinSplitRows(seq: { l: Line; p: ParsedPage }[]): { l: Line; p: ParsedPage }[] {
  const out: { l: Line; p: ParsedPage }[] = [];
  for (const s of seq) {
    const above = out[out.length - 1];
    if (above && above.p === s.p && above.l.cells.length <= 3 && !above.l.cells.some((c) => VALUE.test(c.text.trim())) && /^(?:by|against)\b/i.test(above.l.text.trim()) && OPEN_END.test(above.l.text.trim()) && s.l.cells.length >= 4 && s.l.cells.every((c) => VALUE.test(c.text.trim())) && above.l.cells[above.l.cells.length - 1].x1 <= s.l.cells[0].x0)
      out[out.length - 1] = { p: s.p, l: { ...above.l, text: `${above.l.text} ${s.l.text}`, cells: [...above.l.cells, ...s.l.cells] } };
    else out.push(s);
  }
  return out;
}

function readFrom(lines: { l: Line; p: ParsedPage }[]): Found | null {
  const seq = joinSplitRows(lines);
  // the first row, within a page and a half of the intro, under headings that name criminal proceedings
  const f = seq.findIndex((s, i) => i < 90 && asRow(s.l, null) !== null && (asRow(s.l, null)!.values.length >= 4));
  if (f < 0 || !seq.slice(0, f).some((s) => /\bcrimina/i.test(s.l.text))) return null;
  // the columns: where the rows of the most common length print their figures
  const firstRows: Cell[][] = [];
  // where the labels of the rows end: a heading cell that ends there heads the labels
  let labelEdge = 0;
  for (let i = f; i < seq.length && firstRows.length < 12; i++) {
    const r = asRow(seq[i].l, null);
    if (r) {
      firstRows.push(r.values);
      labelEdge = Math.max(labelEdge, ...r.labelCells.map((c) => c.x1));
    } else if (isProse(seq[i].l)) break;
  }
  const counts = new Map<number, number>();
  for (const v of firstRows) counts.set(v.length, (counts.get(v.length) ?? 0) + 1);
  const k = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
  const full = firstRows.filter((v) => v.length === k);
  const centers = Array.from({ length: k }, (_, j) => {
    const xs = full.map((v) => center(v[j])).sort((a, b) => a - b);
    return xs[Math.floor(xs.length / 2)];
  });
  const gap = k > 1 ? Math.min(...centers.slice(1).map((c, j) => c - centers[j])) : 40;
  const labelRight = centers[0] - gap / 2;
  const nearest = (x: number) => centers.reduce((b, c, j) => (Math.abs(c - x) < Math.abs(centers[b] - x) ? j : b), 0);

  // the body: rows, the groups of parties, labels that wrap, headings printed again on a new page
  const rows: Row[] = [];
  const doubts: string[] = [];
  const groupX: number[] = [];
  /** the groups named in the body: [the index of the first row under it, its name] */
  const named: [number, string][] = [];
  let group: string | null = null;
  let last: 'row' | 'group' | null = null;
  for (let i = f; i < seq.length; i++) {
    const { l, p } = seq[i];
    const text = l.text.trim();
    // a page number, or the marks of footnotes printed on a line of their own ("(5)(6)"), is skipped;
    // the footnotes themselves ("* To the extent quantifiable") end the table
    if (isPageNumber(l) || MARKS_ONLY.test(text)) continue;
    if (/^(?:(?:[*#$@^†‡]+|\(\d{1,2}\))\s*[A-Za-z]|notes?\b)/i.test(text) || isProse(l)) break;
    const r = asRow(l, labelRight);
    if (r) {
      const values: (string | null)[] = Array(k).fill(null);
      const clashes: string[] = [];
      for (const c of r.values) {
        const j = nearest(center(c));
        if (values[j] !== null) clashes.push(`${values[j]}, ${c.text.trim()}`);
        values[j] = c.text.trim();
      }
      rows.push({ label: r.label, values, page: p, line: l, printed: r.values.length, clashes, odd: [] });
      last = 'row';
      continue;
    }
    // a line without figures: on a page the table ran onto, the headings printed again
    const prevPage = seq[i - 1]?.p;
    if (prevPage && prevPage !== p && rows.length) {
      const nextRow = seq.findIndex((s, j) => j > i && asRow(s.l, labelRight) !== null);
      const lead = nextRow > 0 ? seq.slice(i, nextRow).filter((s) => !isPageNumber(s.l)) : [];
      if (lead.some((s) => /\bcrimina|\bproceed|\baggrega/i.test(s.l.text))) {
        // only the line right over the next row stays, where it is a party's name: the rest of a
        // label that broke over the page, or the name of the next group
        const g = lead[lead.length - 1];
        const gi = seq.indexOf(g);
        i = gi - 1;
        if (!(g.l.cells.length === 1 && PARTY.test(g.l.text) && (g.l.x0 < labelRight || groupX.some((x) => Math.abs(x - g.l.x0) < 8)))) i = nextRow - 1;
        continue;
      }
    }
    // cells that wrap onto the next line ("Not" / "applicable"), with the rest of the label where it
    // wraps too: every cell at the right stands under a column whose cell above is not yet a count,
    // an amount or a nil mark, and is one once joined
    const above = rows[rows.length - 1];
    if (last === 'row' && above && above.page === p) {
      const right = l.cells.filter((c) => center(c) >= labelRight);
      const js = right.map((c) => nearest(center(c)));
      const joined = right.map((c, n) => `${above.values[js[n]] ?? ''} ${c.text.trim()}`.trim());
      if (right.length && new Set(js).size === js.length && js.every((j) => above.values[j] !== null && !VALUE.test(above.values[j]!)) && joined.every((x) => VALUE.test(x))) {
        js.forEach((j, n) => (above.values[j] = joined[n]));
        const left = l.cells.filter((c) => center(c) < labelRight);
        if (left.length) above.label = `${above.label} ${left.map((c) => c.text.trim()).join(' ')}`;
        above.odd = above.values.filter((v): v is string => v !== null && !VALUE.test(v));
        continue;
      }
    }
    if (l.cells.length > 1 && !l.cells.every((c) => center(c) < labelRight)) {
      // a row with a cell that is not a figure ("Not ascertainable", "₹ 12.50 crore"): its label at
      // the left, every other cell under a column, at least one of them a figure. Kept as printed.
      const label = l.cells.filter((c) => center(c) < labelRight);
      const rest = l.cells.filter((c) => center(c) >= labelRight);
      const labelText = label.map((c) => c.text.trim()).join(' ');
      const underColumns = rest.every((c) => Math.abs(center(c) - centers[nearest(center(c))]) <= gap / 2 && c.text.trim().length <= 30);
      if (label.length && rest.length && /[A-Za-z]{2}/.test(labelText) && label.every((c) => c.x1 <= rest[0].x0) && underColumns && rest.some((c) => VALUE.test(c.text.trim()))) {
        const values: (string | null)[] = Array(k).fill(null);
        const clashes: string[] = [];
        for (const c of rest) {
          const j = nearest(center(c));
          if (values[j] !== null) clashes.push(`${values[j]}, ${c.text.trim()}`);
          values[j] = c.text.trim();
        }
        rows.push({ label: labelText, values, page: p, line: l, printed: rest.length, clashes, odd: rest.map((c) => c.text.trim()).filter((x) => !VALUE.test(x)) });
        last = 'row';
        continue;
      }
      // the table ends here; a line that names a party and prints cells under the columns may be a
      // row the reader could not read, and the rows after it are not read either
      if ((label.length && PARTY.test(labelText) && rest.length >= 2) || (!label.length && last === 'row' && underColumns))
        doubts.push(`The table was read up to page ${p.pageNo}: the line "${text}" stands where a row would and was not read as one; any rows below it are not read`);
      break;
    }
    const prev = rows[rows.length - 1];
    // a label goes on where it cannot end, or with the rest of its group's name ("Against our Key
    // Managerial" / "Personnel"); the name of another party is the next group
    const tail = group !== null && core(group).toLowerCase().endsWith(core(text).toLowerCase()) && !core(prev?.label ?? '').toLowerCase().endsWith(core(group).toLowerCase());
    const labelOpen = prev && (!balanced(prev.label) || OPEN_END.test(prev.label) || /^[a-z(]/.test(text) || tail);
    if (last === 'row' && labelOpen) prev.label = `${prev.label} ${text}`;
    else if (last === 'group' && group !== null && (!balanced(group) || OPEN_END.test(group) || /^[a-z(]/.test(text))) {
      group = `${group} ${text}`;
      named[named.length - 1][1] = group;
    } else {
      group = text;
      groupX.push(l.x0);
      named.push([rows.length, text]);
      last = 'group';
    }
  }
  if (rows.length < 2) return null;

  // the group named just above the first row, if the line there is a party's name where groups stand
  const before = seq.slice(0, f).filter((s) => !isPageNumber(s.l));
  const top = before[before.length - 1];
  const topIsGroup = top && top.l.cells.length === 1 && PARTY.test(top.l.text) && !/\d/.test(top.l.text) && (top.l.x0 < labelRight || groupX.some((x) => Math.abs(x - top.l.x0) < 8));
  const firstGroup = topIsGroup ? top.l.text.trim() : null;
  const groupFor = (i: number) => {
    let g = firstGroup;
    for (const [at, name] of named) if (at <= i) g = name;
    return g;
  };

  // the headings: every line between the end of the intro and the first row (or the group above it)
  const above = before.slice(0, topIsGroup ? -1 : undefined);
  const firstHead = above.findIndex((s) => /\bcrimina/i.test(s.l.text) || s.l.cells.length > 1);
  const introEnd = above.slice(0, Math.max(0, firstHead)).reduce((e, s, i) => (s.l.cells.length === 1 && /[:.]$/.test(s.l.text.trim()) ? i : e), -1);
  const headLines = above.slice(introEnd + 1).filter((s) => !isProse(s.l));
  let unit: string | null = null;
  const parts: string[][] = Array.from({ length: k + 1 }, () => []);
  for (const { l } of headLines) {
    if (SCALE_LINE.test(l.text.trim())) {
      unit = l.text.trim();
      continue;
    }
    for (const c of [...l.cells].sort((a, b) => a.x0 - b.x0)) parts[c.x1 <= labelEdge + 8 ? 0 : nearest(center(c)) + 1].push(c.text);
  }
  const columns = parts.map((p, j) => joinHeading(p) || (j === 0 ? 'Party' : `Column ${j}`));
  if (!columns.slice(1).some((c) => /crimina/i.test(c))) doubts.push('No column heading names criminal proceedings: the headings may stand over other columns than read');

  for (const r of rows) {
    if (r.odd.length) doubts.push(`Row "${r.label}" on page ${r.page.pageNo}: ${r.odd.map((x) => `"${x}"`).join(', ')} ${r.odd.length === 1 ? 'is' : 'are'} not a count, an amount or a nil mark; kept as printed`);
    if (r.clashes.length) doubts.push(`Row "${r.label}" on page ${r.page.pageNo}: two figures stand under one column (${r.clashes.join('; ')})`);
    if (r.printed !== k) doubts.push(`Row "${r.label}" on page ${r.page.pageNo} prints ${r.printed} figures, not ${k}: the blank cells are left blank`);
  }
  const out = rows.map((r, i) => {
    const g = groupFor(i);
    const label = g && !names(r.label, g) ? `${core(g)}: ${r.label}` : r.label;
    return [label, ...r.values.map((v) => v ?? '')];
  });
  // the unit printed on a line of its own goes with the column of amounts, unless it names one already
  const withUnit = unit ? columns.map((c, j) => (j > 0 && /\bamount|\binvolved/i.test(c) && !/₹|\brs\b|lakh|million|crore|thousand/i.test(c) ? `${c} (${unit.replace(/^\(|\)$/g, '').trim()})` : c)) : columns;
  return { columns: withUnit, rows: out, rowPages: rows.map((r) => r.page.pageNo), pages: [...new Set(rows.map((r) => r.page))], first: rows[0], doubts, unit };
}

/** Reads the summary of outstanding litigation of the document, if it prints one, as a table field. */
export function litigationSummary(ctx: ExtractContext, where: string, pages: ParsedPage[] = ctx.parsed.pages, confidence = 0.85): boolean {
  const t = readLitigationSummary(pages);
  if (!t) return false;
  const page = t.first.page;
  const value: TableValue = { columns: t.columns, rows: t.rows, ...(t.pages.length > 1 ? { rowPages: t.rowPages } : {}) };
  add(ctx, 'risk.litigationSummary', value, {
    raw: `${t.rows.length} rows of the summary of outstanding litigation`,
    page,
    excerpt: `${t.columns.join(' | ')} || ${t.rows[0].join(' | ')}`,
    locator: `${where}: summary of outstanding litigation`,
    confidence: confidenceForPage(page, t.doubts.length ? Math.min(confidence, 0.6) : confidence),
    method: 'table',
    basedOn: t.pages.filter((p) => p !== page),
    notes: [
      `As printed: ${t.rows.length} rows by party, ${t.columns.length - 1} columns by kind of case${t.unit ? `; amounts ${t.unit}` : ''}${t.pages.length > 1 ? `; pages ${t.pages.map((p) => p.pageNo).join(', ')}` : ''}`,
      ...t.doubts,
    ],
  });
  return true;
}

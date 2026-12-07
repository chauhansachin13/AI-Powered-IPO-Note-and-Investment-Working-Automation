// The listed-peer comparison table of the "Basis for Offer Price" section. Which ratios it shows,
// and in what order, differs from one offer document to the next, so every figure is read under
// the heading printed above it: the columns are found from where the figures stand, the headings
// are matched to them by position, and a company name that wraps is put back together from its lines.

import type { Cell, Line, ParsedPage } from '../types';
import { parseNumber } from '../util/numbers';
import { decideLayouts, joinWrapped, Run } from './rowLayout';

/** What a column holds, as told by its printed heading. */
export type PeerKind = 'serial' | 'revenue' | 'face' | 'price' | 'pe' | 'epsBasic' | 'epsDiluted' | 'epsBoth' | 'eps' | 'ronw' | 'nav' | 'other';

export interface PeerColumn {
  kind: PeerKind | 'name' | 'basis';
  label: string;
  /** the heading as printed, its wrapped lines joined; empty for the name and basis columns */
  printed: string;
}

export interface PeerTable {
  columns: PeerColumn[];
  rows: (string | number | null)[][];
  /** the row of the issuer itself, when the table has one */
  issuerRow: number | null;
  page: ParsedPage;
  /** the table's lines on its first page (for the citation box) */
  lines: Line[];
  notes: string[];
  /** what could not be settled from the page; the caller lowers its confidence */
  doubts: string[];
}

/** The lines of one page that belong to the peer comparison part of the section. */
export interface BlockPart {
  page: ParsedPage;
  lines: Line[];
}

const MARK = String.raw`[*#^@†‡]*`;
/** A printed figure: "1,286.95", "2,76,101.10", "-0.70", "(3.25)", "11.28%", "NA#" is not one. */
const NUM = new RegExp(String.raw`^\(?[-–−]?(?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d+)?\)?%?${MARK}$`);
/** A cell that says there is no figure: "NA", "N.A.", "-", "[●]", "Not applicable". */
const BLANK = new RegExp(String.raw`^(?:N\.?\s?A\.?|NM|Nil|Negative|Not\s+(?:applicable|available|meaningful|ascertainable)|[-–—]+|\[\s*[●•]?\s*\])${MARK}$`, 'i');
const SERIAL = /^\(?\d{1,3}[.)]?$/;
const BASIS = /^(Consolidated|Standalone)[*#^@†‡]*$/i;
/** A line that ends the table: the notes and sources under it. */
const END = /^(?:Notes?|Sources?)\b|^[*#^@†‡]+(?:\s|$)/i;
/** A heading inside the table that separates the issuer from its peers: "Listed Peers", "Peer Group:". */
const GROUP = /^(?:(?:listed|industry|our|domestic|global|indian|international|comparable)\s+)*(?:peers?(?:\s+(?:group|companies|set))?|companies)\b[\s:*#^@†‡]*$/i;
/** A line of the name column's own heading: "Name of the", "Company", "S. No.". */
const NAME_HEADING = /^(?:(?:name|of|the|company|companies|bank|banks|particulars?|listed|peers?|group|issuer|entity|entities|standalone|consolidated|basis|s(?:r|l)?\.?|no\.?|and|#|\/|&)[\s.,/]*)+$/i;
const UNIT_LINE = /^\(?[^()]{0,30}(?:₹|Rs\.?|INR)[^()]{0,30}\)?\.?$/i;

interface Fig {
  text: string;
  x0: number;
  x1: number;
}

const cellsOf = (ln: Line) => ln.cells.filter((c) => c.text.trim());

/** The figures at the end of a line, and the cells in front of them. */
function figures(ln: Line): { head: Cell[]; figs: Fig[] } {
  const cells = cellsOf(ln);
  const figs: Fig[] = [];
  let k = cells.length;
  while (k > 0) {
    const c = cells[k - 1];
    const t = c.text
      .trim()
      .replace(/(?:₹|Rs\.?)\s*/g, '')
      .replace(/\s+%/g, '%');
    if (BLANK.test(t)) figs.unshift({ text: t, x0: c.x0, x1: c.x1 });
    else {
      const toks = t.split(/\s+/).filter(Boolean);
      if (!toks.length || !toks.every((x) => NUM.test(x) || BLANK.test(x))) break;
      // figures run together in one cell: each is placed by its share of the cell's width
      const w = (c.x1 - c.x0) / t.length;
      const parts: Fig[] = [];
      let pos = 0;
      for (const tok of toks) {
        const at = t.indexOf(tok, pos);
        parts.push({ text: tok, x0: c.x0 + at * w, x1: c.x0 + (at + tok.length) * w });
        pos = at + tok.length;
      }
      figs.unshift(...parts);
    }
    k--;
  }
  return { head: cells.slice(0, k), figs };
}

/** A sentence, not a table line: one long cell, or a short line that ends like a sentence. */
function isProse(ln: Line): boolean {
  const n = cellsOf(ln).length;
  const t = ln.text.trim();
  return (n === 1 && t.length >= 50) || (n <= 2 && t.length > 40 && /[.:;]$/.test(t));
}

function unitOf(s: string): string | null {
  const m = /\b(millions?|mn|crores?|cr|lakhs?|lacs?)\b/i.exec(s);
  if (!m) return null;
  const u = m[1].toLowerCase();
  return /^m/.test(u) ? 'mn' : /^c/.test(u) ? 'crore' : 'lakh';
}

/** What a figure column holds, from its printed heading (a narrow column may break a word: "RoN W"). */
export function peerKind(printed: string): PeerKind {
  const up = printed.toUpperCase();
  const s = up.replace(/[^A-Z0-9]/g, '');
  if (/^(?:SNO|SRNO|SLNO|SN|SR|SL|NO)$/.test(s)) return 'serial';
  if (/MARKETCAP|MCAP/.test(s)) return 'other';
  if (/(?<![A-Z])P\s*\/\s*E(?![A-Z])|PRICE\s*(?:TO|\/)?\s*EARNING/.test(up)) return 'pe';
  if (/RONW|RETURNONNETWORTH/.test(s)) return 'ronw';
  if (/NAV|NETASSETVALUE/.test(s)) return 'nav';
  if (/EPS|EARNINGS?PERSHARE/.test(s)) {
    const basic = /BASIC/.test(s);
    const diluted = /DILUTED/.test(s);
    return basic && diluted ? 'epsBoth' : basic ? 'epsBasic' : diluted ? 'epsDiluted' : 'eps';
  }
  if (/REVENUEFROMOPERATION/.test(s)) return 'revenue';
  if (/FACEVALUE/.test(s)) return 'face';
  if (/CLOSING(?:MARKET)?PRICE|CMP|MARKETPRICE|SHAREPRICE/.test(s)) return 'price';
  return 'other';
}

const LABEL: Partial<Record<PeerKind, string>> = {
  face: 'Face value (₹)',
  price: 'Closing price (₹)',
  pe: 'P/E (x)',
  epsBasic: 'EPS basic (₹)',
  epsDiluted: 'EPS diluted (₹)',
  epsBoth: 'EPS basic and diluted (₹)',
  eps: 'EPS (₹)',
  ronw: 'RoNW (%)',
  nav: 'NAV per share (₹)',
};

const nameKey = (s: string) =>
  s
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/(?:LIMITED|LTD)$/, '');

/**
 * The peer comparison table in the lines that follow its heading; null when there is none, or
 * when its headings do not show it to be a table of per-share ratios.
 * `issuerName` (from the cover page) marks the issuer's own row when the table names it in full.
 */
export function readPeerTable(parts: BlockPart[], issuerName: string | null = null): PeerTable | null {
  // ---- the first row of figures: three or more at the end of a line
  let sp = -1;
  let si = -1;
  find: for (let p = 0; p < Math.min(parts.length, 3); p++) {
    for (let i = 0; i < parts[p].lines.length; i++) {
      const f = figures(parts[p].lines[i]).figs;
      if (f.length >= 3 && !f.every((x) => /^\(\d{1,2}\)$/.test(x.text))) {
        sp = p;
        si = i;
        break find;
      }
    }
  }
  if (sp < 0) return null;
  const L0 = parts[sp].lines;

  // ---- the heading lines above it, up to the sentence that introduces the table
  let hTop = si;
  while (hTop > 0 && si - hTop < 14 && !isProse(L0[hTop - 1])) hTop--;
  // a line that only states the unit ("(₹ in million)") above the headings applies to the whole table
  let unit: string | null = null;
  if (hTop < si && cellsOf(L0[hTop]).length === 1 && UNIT_LINE.test(L0[hTop].text.trim()) && unitOf(L0[hTop].text)) {
    unit = unitOf(L0[hTop].text);
    hTop++;
  }
  if (hTop >= si) return null;

  // ---- how many figure columns: the count most rows have
  interface Cand {
    p: number;
    i: number;
    head: Cell[];
    figs: Fig[];
  }
  const cands: Cand[] = [];
  const others: Cell[] = [];
  scan: for (let p = sp; p < Math.min(parts.length, sp + 3); p++) {
    const L = parts[p].lines;
    for (let i = p === sp ? si : 0; i < L.length; i++) {
      if (END.test(L[i].text.trim())) break scan;
      const f = figures(L[i]);
      if (f.figs.length >= 3) cands.push({ p, i, ...f });
      else if (!isProse(L[i])) others.push(...cellsOf(L[i]));
    }
  }
  const tally = new Map<number, number>();
  for (const c of cands) tally.set(c.figs.length, (tally.get(c.figs.length) ?? 0) + 1);
  const firstCount = cands[0].figs.length;
  const N = [...tally.entries()].sort((a, b) => b[1] - a[1] || (a[0] === firstCount ? -1 : b[0] === firstCount ? 1 : b[0] - a[0]))[0][0];
  const full = cands.filter((c) => c.figs.length === N);
  // each column's extent, from where its figures stand
  const bands = Array.from({ length: N }, (_, k) => ({ x0: Math.min(...full.map((c) => c.figs[k].x0)), x1: Math.max(...full.map((c) => c.figs[k].x1)) }));
  const doubts: string[] = [];
  if (bands.some((b, k) => k > 0 && b.x0 < bands[k - 1].x1 - 1)) doubts.push(`Page ${parts[sp].page.pageNo}: the figures of the peer table do not stand in clear columns`);
  const b0 = bands[0].x0;
  // names end left of the first figure column
  const headRight = Math.max(-Infinity, ...full.flatMap((c) => c.head.map((x) => x.x1)), ...others.filter((x) => x.x1 <= b0 - 1).map((x) => x.x1));

  // ---- lines of the first row's own name standing above its figures are not part of the heading
  const inNameZone = (ln: Line) => cellsOf(ln).every((c) => c.x1 <= b0 - 1);
  let hEnd = si;
  while (hEnd - 1 > hTop && inNameZone(L0[hEnd - 1]) && !NAME_HEADING.test(L0[hEnd - 1].text.trim()) && !GROUP.test(L0[hEnd - 1].text.trim())) hEnd--;

  // ---- headings: each heading cell goes to the figure column it stands over
  const colCells: { c: Cell; li: number }[][] = bands.map(() => []);
  const headWords: string[] = [];
  for (let li = hTop; li < hEnd; li++) {
    for (const c of cellsOf(L0[li])) {
      const t = c.text.trim();
      const left =
        NAME_HEADING.test(t) && c.x1 <= b0 - 1
          ? true
          : c.x1 <= headRight + 1
            ? true
            : c.x0 >= b0 - 1
              ? false
              : c.x0 - headRight < b0 - c.x1;
      if (left) {
        headWords.push(t);
        continue;
      }
      const over = bands.map((b, k) => ({ k, o: Math.min(b.x1, c.x1) - Math.max(b.x0, c.x0) })).filter((x) => x.o >= 2);
      if (over.length) over.forEach((x) => colCells[x.k].push({ c, li }));
      else {
        const dist = (b: { x0: number; x1: number }) => (c.x1 < b.x0 ? b.x0 - c.x1 : c.x0 > b.x1 ? c.x0 - b.x1 : 0);
        let best = 0;
        bands.forEach((b, k) => {
          if (dist(b) < dist(bands[best])) best = k;
        });
        colCells[best].push({ c, li });
      }
    }
  }
  // a heading set across two columns ("EPS (₹)" over "Basic" and "Diluted") is centred between
  // them and may reach only one column's figures; it shows by standing over the next column's own
  // heading, which no heading of a single column does
  const own = colCells.map((cs) => [...cs]);
  own.forEach((cs, k) => {
    for (const h of cs) {
      for (const j of [k - 1, k + 1]) {
        if (j < 0 || j >= N || colCells[j].includes(h)) continue;
        const under = own[j].some((g) => g.li > h.li && !own[k].includes(g) && Math.min(g.c.x1, h.c.x1) - Math.max(g.c.x0, h.c.x0) >= 2);
        if (under) colCells[j].push(h);
      }
    }
  });
  const printed = colCells.map((cs) =>
    cs
      .sort((a, b) => a.li - b.li || a.c.x0 - b.c.x0)
      .map((x) => x.c.text.trim())
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim(),
  );
  const kinds = printed.map(peerKind);
  // a table of per-share ratios shows at least two of these
  if (new Set(kinds.filter((k) => ['pe', 'epsBasic', 'epsDiluted', 'epsBoth', 'eps', 'nav', 'ronw', 'face', 'price'].includes(k))).size < 2) return null;
  const serialHeading = headWords.some((t) => /^(?:S(?:r|l)?\.?\s*No\.?|Sr\.?|Sl\.?|No\.?|#)$/i.test(t));

  // ---- serial numbers in front of the names: stated by the heading, or running 1, 2, 3 down the rows
  const firstSerials = full.map((c) => (c.head.length && SERIAL.test(c.head[0].text.trim()) ? parseInt(c.head[0].text.replace(/\D/g, ''), 10) : null));
  const numbered = firstSerials.filter((x): x is number => x !== null);
  const hasSerial = serialHeading || (numbered.length >= 2 && numbered.length >= 0.6 * full.length && numbered.every((x, k) => k === 0 || x === numbered[k - 1] + 1));
  const nameCells = (cells: Cell[]) => cells.filter((c, k) => !(hasSerial && k === 0 && SERIAL.test(c.text.trim())) && !BASIS.test(c.text.trim()));
  const nameText = (cells: Cell[]) =>
    nameCells(cells)
      .map((c) => c.text.trim())
      .join(' ');
  // names set flush left all start at one x
  const starts = full
    .map((c) => nameCells(c.head)[0])
    .filter((c): c is Cell => !!c)
    .map((c) => c.x0);
  let flushX: number | null = null;
  if (starts.length) {
    const count = new Map<number, number>();
    for (const x of starts) count.set(Math.round(x), (count.get(Math.round(x)) ?? 0) + 1);
    const modeX = [...count.entries()].sort((a, b) => b[1] - a[1])[0][0];
    if (starts.filter((x) => Math.abs(x - modeX) <= 1.5).length >= 0.6 * starts.length) flushX = modeX;
  }

  // ---- the table's lines: rows of figures, lines of names, headings between groups
  type Placed = (Fig | null)[];
  const bandOf = (f: Fig): number | null => {
    let best: number | null = null;
    let bestOver = 1;
    bands.forEach((b, k) => {
      const o = Math.min(b.x1, f.x1) - Math.max(b.x0, f.x0);
      if (o >= bestOver) {
        best = k;
        bestOver = o;
      }
    });
    if (best !== null) return best;
    let near: number | null = null;
    let d = 15;
    bands.forEach((b, k) => {
      const g = f.x1 < b.x0 ? b.x0 - f.x1 : f.x0 - b.x1;
      if (g < d) {
        near = k;
        d = g;
      }
    });
    return near;
  };
  type Seen = { kind: 'row'; head: Cell[]; figs: Placed; partial: boolean } | { kind: 'name' | 'group' | 'end' | 'skip' };
  const classify = (ln: Line): Seen => {
    const cells = cellsOf(ln);
    const t = ln.text.trim();
    if (!cells.length) return { kind: 'skip' };
    if (cells.length === 1 && /^\d{1,4}$/.test(t)) return { kind: 'skip' }; // a page number, or a serial number on its own line
    let { head, figs } = figures(ln);
    // more figures than columns: those standing left of the figure columns belong with the name (a serial number)
    while (figs.length > N && figs[0].x1 <= b0 - 2) {
      head = [...head, { text: figs[0].text, x0: figs[0].x0, x1: figs[0].x1, y: ln.y, h: ln.h }];
      figs = figs.slice(1);
    }
    const headInZone = head.every((c) => c.x1 <= b0 + 1);
    if (figs.length === N && headInZone) return { kind: 'row', head, figs, partial: false };
    if (figs.length >= 2 && figs.length < N && headInZone) {
      // fewer figures than columns (a cell left empty): each stands under its own heading
      const at = figs.map(bandOf);
      if (at.every((k, j) => k !== null && (j === 0 || k > at[j - 1]!))) {
        const placed: Placed = bands.map(() => null);
        figs.forEach((f, j) => (placed[at[j]!] = f));
        return { kind: 'row', head, figs: placed, partial: true };
      }
    }
    if (GROUP.test(t)) return { kind: 'group' };
    if (END.test(t)) return { kind: 'end' };
    if (!inNameZone(ln)) return { kind: 'end' };
    if (cells.every((c) => SERIAL.test(c.text.trim()))) return { kind: 'skip' };
    const first = nameCells(cells)[0];
    if (!first) return { kind: 'skip' };
    return flushX !== null && Math.abs(first.x0 - flushX) > 3 ? { kind: 'end' } : { kind: 'name' };
  };

  interface RowLine {
    i: number;
    head: Cell[];
    figs: Placed;
    partial: boolean;
  }
  interface PartRun {
    p: number;
    rows: RowLine[];
    pre: number[];
    between: number[][];
    post: number[];
    /** a group heading ("Listed Peers") follows this run */
    beforeGroup: boolean;
  }
  const runs: PartRun[] = [];
  let ended = false;
  for (let p = sp; p < parts.length && !ended; p++) {
    const L = parts[p].lines;
    let from = p === sp ? hEnd : 0;
    if (p > sp) {
      // a table carried over the page: it goes on only if rows of figures follow, under a repeated heading or none
      const next = L.findIndex((ln, i) => i < 20 && classify(ln).kind === 'row');
      if (next < 0 || L.slice(0, next).some((ln) => END.test(ln.text.trim()))) break;
      from = next;
      while (from > 0 && classify(L[from - 1]).kind === 'name' && !NAME_HEADING.test(L[from - 1].text.trim())) from--;
    }
    let cur: PartRun | null = null;
    for (let i = from; i < L.length; i++) {
      const seen = classify(L[i]);
      if (seen.kind === 'skip') continue;
      if (seen.kind === 'end') {
        ended = true;
        break;
      }
      if (seen.kind === 'group') {
        if (cur) cur.beforeGroup = true;
        cur = null;
        continue;
      }
      if (!cur) {
        cur = { p, rows: [], pre: [], between: [], post: [], beforeGroup: false };
        runs.push(cur);
      }
      const run: PartRun = cur;
      if (seen.kind === 'row') {
        if (run.rows.length) run.between.push(run.post);
        else run.pre = run.post;
        run.post = [];
        run.rows.push({ i, head: seen.head, figs: seen.figs, partial: seen.partial });
      } else run.post.push(i);
    }
  }
  const withRows = runs.filter((r) => r.rows.length);
  if (!withRows.length) return null;

  // ---- names: the layout that accounts for every name line
  const decided = decideLayouts(
    withRows.map((r): Run => ({
      values: r.rows.map((x) => x.i),
      frag: r.rows.map((x) => nameText(x.head) !== ''),
      pre: r.pre,
      between: r.between,
      post: r.post,
      y: (i) => parts[r.p].lines[i].y,
    })),
    true,
  );
  const issuerKey = issuerName ? nameKey(issuerName) : null;
  const hasBasis = withRows.some((r) => r.rows.some((x) => x.head.some((c) => BASIS.test(c.text.trim()))));
  const keep = kinds.map((k) => k !== 'serial');
  const rows: (string | number | null)[][] = [];
  const used: Line[] = [];
  let issuerRow: number | null = null;
  let partial = 0;
  withRows.forEach((r, k) => {
    const L = parts[r.p].lines;
    const pageNo = parts[r.p].page.pageNo;
    const { rowsOf, doubt } = decided[k];
    if (doubt === 'two-layouts') doubts.push(`Page ${pageNo}: the lines of the company names fit more than one row layout, and the spacing does not settle which`);
    if (doubt === 'no-layout') doubts.push(`Page ${pageNo}: the lines of the company names do not fit a regular row layout; each line was given to the nearest row`);
    r.rows.forEach((row, j) => {
      const mine = [...rowsOf[j].above, row.i, ...rowsOf[j].below];
      let name = joinWrapped(mine.map((i) => (i === row.i ? nameText(row.head) : nameText(cellsOf(L[i])))))
        .replace(/([A-Za-z.)])[*#^@†‡]+(?=\s|$)/g, '$1')
        .trim();
      const basisCell = row.head.find((c) => BASIS.test(c.text.trim()));
      // the issuer's own row: named "Our Company", named in full, or the one row set above the "Listed peers" heading
      const unnamed = /^(?:(?:our|the)\s+company|company|our|(?:the\s+)?issuer(?:\s+company)?)$/i.test(name);
      const own = unnamed || (issuerKey !== null && nameKey(name) === issuerKey) || (k === 0 && r.rows.length === 1 && r.beforeGroup);
      if (own && issuerRow === null) {
        issuerRow = rows.length;
        name = unnamed ? 'Issuer (this company)' : `${name} (issuer)`;
      }
      if (row.partial) partial++;
      const values = row.figs.map((f) => (f === null || BLANK.test(f.text) ? null : parseNumber(f.text).value)).filter((_, c) => keep[c]);
      rows.push([name, ...(hasBasis ? [basisCell ? basisCell.text.trim().replace(/[*#^@†‡]+$/, '') : null] : []), ...values]);
      if (r.p === withRows[0].p) used.push(...mine.map((i) => L[i]));
    });
  });
  if (partial) doubts.push(`${partial} ${partial === 1 ? 'row has' : 'rows have'} fewer figures than the table has columns; each figure was placed under the heading it stands below`);
  if (rows.some((r) => !String(r[0]).trim())) doubts.push('A row of the peer table has figures but no company name');

  // ---- column labels: the bank's wording where the heading is a known ratio, else the heading as printed
  const shown = kinds.map((kind, c) => ({ kind, printed: printed[c] })).filter((_, c) => keep[c]);
  const once = (kind: PeerKind) => shown.filter((x) => x.kind === kind).length === 1;
  const columns: PeerColumn[] = [
    { kind: 'name', label: 'Company', printed: '' },
    ...(hasBasis ? [{ kind: 'basis' as const, label: 'Basis', printed: '' }] : []),
    ...shown.map(({ kind, printed: text }): PeerColumn => {
      if (kind === 'revenue' && once(kind)) {
        const u = unitOf(text) ?? unit;
        return { kind, label: u ? `Revenue from operations (₹ ${u})` : 'Revenue from operations', printed: text };
      }
      const label = LABEL[kind];
      return { kind, label: label && once(kind) ? label : text || 'Column without a heading', printed: text };
    }),
  ];
  const notes = [`Figure columns as printed: ${shown.map((x) => x.printed || '(no heading)').join(' | ')}`];
  const check = priceEarningsCheck(columns, rows, issuerRow);
  if (check) notes.push(check);
  return { columns, rows, issuerRow, page: parts[withRows[0].p].page, lines: used, notes, doubts };
}

/**
 * A check inside the table: a peer's printed P/E against its closing price divided by its EPS, to
 * the rounding of the printed figures. Says which rows differ; null when the table lacks a column.
 */
function priceEarningsCheck(columns: PeerColumn[], rows: (string | number | null)[][], issuerRow: number | null): string | null {
  const at = (...kinds: PeerColumn['kind'][]) => columns.findIndex((c) => kinds.includes(c.kind));
  const iPrice = at('price');
  const iPe = at('pe');
  const epsCols = columns.map((c, i) => (['epsDiluted', 'epsBoth', 'eps', 'epsBasic'].includes(c.kind) ? i : -1)).filter((i) => i >= 0);
  if (iPrice < 0 || iPe < 0 || !epsCols.length) return null;
  const iMain = (['epsDiluted', 'epsBoth', 'eps', 'epsBasic'] as const).map((k) => at(k)).find((i) => i >= 0)!;
  let peers = 0;
  let checked = 0;
  const differ: string[] = [];
  rows.forEach((r, k) => {
    if (k === issuerRow) return;
    peers++;
    const price = r[iPrice];
    const pe = r[iPe];
    if (typeof price !== 'number' || typeof pe !== 'number') return;
    const eps = epsCols.map((i) => r[i]).filter((x): x is number => typeof x === 'number' && x > 0.01);
    if (!eps.length) return;
    checked++;
    const agrees = eps.some((e) => pe >= (price - 0.005) / (e + 0.005) - 0.006 && pe <= (price + 0.005) / (e - 0.005) + 0.006);
    if (!agrees) {
      const main = typeof r[iMain] === 'number' && (r[iMain] as number) > 0.01 ? (r[iMain] as number) : eps[0];
      differ.push(`${r[0]} (printed ${pe.toFixed(2)}, price ÷ EPS ${(price / main).toFixed(2)})`);
    }
  });
  if (!checked) return null;
  const which = checked < peers ? `the ${checked} of ${peers} peer rows that state all three figures` : checked === 1 ? 'the one peer row' : checked === 2 ? 'both peer rows' : `all ${checked} peer rows`;
  if (!differ.length) return `Row check: the printed P/E equals closing price ÷ EPS in ${which}`;
  if (differ.length === checked && checked > 2) return `Row check: the printed P/E is not closing price ÷ the EPS printed beside it in any of ${which}; the table's notes say what it is based on`;
  return `Row check: the printed P/E differs from closing price ÷ EPS in ${differ.length} of ${checked} peer rows: ${differ.join('; ')}`;
}

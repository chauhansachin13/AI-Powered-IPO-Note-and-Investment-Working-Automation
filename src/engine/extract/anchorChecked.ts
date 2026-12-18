// Anchor allocation table read figure by figure, for letters the line reader cannot follow:
// scanned pages, where OCR breaks a row into pieces and misreads separators ("1.13.600"), and
// tables whose figures are not printed the way that reader expects. No single reading is trusted:
//   - a row is taken only when two of its three figures agree through the allocation price and
//     the total allocated, both stated in the letter's opening paragraph
//     (shares x price = amount; shares / total = the printed percentage);
//   - a table is taken only when its rows, in order up to its "Total" line, add up exactly to
//     the total number of shares allocated.
// Names cannot be checked by arithmetic. They are put together from the name column with the
// shared row-layout logic and returned with the OCR confidence of their words, for the caller to
// flag. Where the letter prints the table more than once, the copies are compared.

import type { Line, ParsedPage } from '../types';
import { decideLayouts, joinWrapped, Run } from './rowLayout';

/** One printed word with its place on the page. */
interface Word {
  text: string;
  x0: number;
  x1: number;
  /** vertical centre of its cell */
  c: number;
  h: number;
  conf: number | null;
  page: number;
  line: number;
  /** position in its cell; the cell's height and centre are those of its first word */
  k: number;
}

/** A word, or two neighbouring words, read as a figure. */
interface Figure {
  words: Word[];
  /** the digits before the decimals */
  digits: string;
  int: number;
  /** one or two decimal digits */
  dec: string | null;
  /** printed with a % sign */
  pct: boolean;
  x0: number;
  x1: number;
  c: number;
}

/** A row whose figures agree. */
interface Checked {
  page: number;
  /** vertical centre of the row's figures, skew removed */
  c: number;
  shares: number;
  /** the figures that agree; null where one was not read or does not agree */
  s: Figure | null;
  p: Figure | null;
  a: Figure | null;
}

export type Basis = 'all' | 'shares-amount' | 'amount-pct' | 'shares-pct';

export interface CheckedRow {
  name: string;
  shares: number;
  /** % of the anchor portion: as printed where it was read, else worked out from the shares */
  pct: number;
  /** as printed where it was read, else shares x the allocation price */
  amount: number;
  /** which of the row's figures agree */
  basis: Basis;
  page: ParsedPage;
  /** the lines the row's figures and name stand on */
  lines: Line[];
  /** mean OCR confidence of the name's words (0 to 100); null on a page with a text layer */
  nameConf: number | null;
}

export interface CheckedTable {
  rows: CheckedRow[];
  /** the table's total line, where its figures were read and agree */
  total: { page: ParsedPage; line: Line; shares: number; amount: number } | null;
  /** what the layout of the names did not settle */
  doubts: string[];
  /**
   * other complete copies of the table in the letter: their pages, how many names read letter for
   * letter the same there, and how many differ by no more than a few misread letters
   */
  copies: { pages: number[]; sameNames: number; alikeNames: number }[];
  /** true when a page of the table was read by OCR */
  scanned: boolean;
  /** number of rows contributed by the companion OCR view during multi-view fusion */
  fusedFromAlt?: number;
}

export interface CheckedResult {
  table: CheckedTable | null;
  /** when no table adds up: the longest run of checked rows, for the document notes */
  partial: { rows: number; shares: number; pages: number[] } | null;
}

/** Edits (insert, delete, change a character) that turn one text into the other. */
function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur.push(Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)));
    prev = cur;
  }
  return prev[b.length];
}

/** Two readings of one name that differ by no more than a few misread letters. */
function readAlike(a: string, b: string): boolean {
  const x = key(a);
  const y = key(b);
  return editDistance(x, y) <= Math.max(2, Math.round(0.2 * Math.max(x.length, y.length)));
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};
const key = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
const HYPHEN = /^[-–—]+$/;
/** a row number as printed or as a scan gives it: "7", "7.", "(7)", "[3" */
const SERIAL = /^[[(|]*\d{1,3}[.)\]|;:,]*$/;

function wordsOf(page: ParsedPage, pi: number): Word[] {
  const out: Word[] = [];
  page.lines.forEach((ln, li) => {
    for (const cell of ln.cells) {
      const len = cell.text.length || 1;
      const w = cell.x1 - cell.x0;
      let k = 0;
      for (const m of cell.text.matchAll(/\S+/g)) {
        out.push({
          text: m[0],
          x0: cell.x0 + (w * m.index!) / len,
          x1: cell.x0 + (w * (m.index! + m[0].length)) / len,
          c: cell.y + 0.35 * cell.h,
          h: cell.h,
          conf: cell.conf ?? null,
          page: pi,
          line: li,
          k: k++,
        });
      }
    }
  });
  return out;
}

/**
 * A word as a figure. Group separators may be read as full stops, commas or colons in any mix
 * ("2.00.,97.600", "2:02,840"); only a last group of one or two digits is a decimal part.
 */
function readFigure(text: string): { digits: string; int: number; dec: string | null; pct: boolean } | null {
  let t = text
    .replace(/^(?:Rs\.?|INR|₹)/i, '')
    .replace(/^[^0-9A-Za-z]+/, '')
    .replace(/\/-$/, '');
  const pct = /%[^0-9A-Za-z]*$/.test(t);
  t = t.replace(/[^0-9A-Za-z]+$/, '');
  if (!/^\d(?:[\d.,:]*\d)?$/.test(t)) return null;
  const groups = t.split(/[.,:]+/);
  const tail = groups[groups.length - 1];
  const hasDec = groups.length >= 2 && tail.length <= 2;
  const digits = (hasDec ? groups.slice(0, -1) : groups).join('');
  if (digits.length > 13) return null;
  return { digits, int: Number(digits), dec: hasDec ? tail : null, pct };
}

function figuresOf(words: Word[], H: number): Figure[] {
  const single = words.map((w): Figure | null => {
    const f = readFigure(w.text);
    return f ? { ...f, words: [w], x0: w.x0, x1: w.x1, c: w.c } : null;
  });
  const out = single.filter((f): f is Figure => f !== null);
  // a count the scan split in two ("1 60000"): neighbours on one line, read as one figure
  for (let i = 0; i + 1 < words.length; i++) {
    const a = single[i];
    const b = single[i + 1];
    if (!a || !b || a.dec !== null || b.dec !== null || a.pct || b.pct) continue;
    if (words[i].line !== words[i + 1].line || words[i + 1].x0 - words[i].x1 > 0.8 * H) continue;
    const digits = a.digits + b.digits;
    if (digits.length > 13) continue;
    out.push({ words: [words[i], words[i + 1]], digits, int: Number(digits), dec: null, pct: false, x0: a.x0, x1: b.x1, c: a.c });
  }
  return out;
}

/** The rows of one page whose figures agree, at most one for each printed row. */
function checkedOn(figs: Figure[], cy: (o: { c: number; x0: number }) => number, tol: number, P100: number, total: number, pi: number): Checked[] {
  const isShares = (f: Figure, n: number) => f.dec === null && !f.pct && f.int === n;
  // the printed percentage is the share of the total to two decimals, rounded or cut off
  const isPct = (f: Figure, n: number) => {
    if (f.int > 100) return false;
    if (f.dec !== null && f.dec.length === 2) return Math.abs(f.int + Number(f.dec) / 100 - (100 * n) / total) <= 0.01 + 1e-9;
    return n === total && f.int === 100 && (f.pct || f.dec !== null);
  };
  const near = (f: Figure, g: Figure) => Math.abs(cy(f) - cy(g)) <= tol && !f.words.some((w) => g.words.includes(w));
  const nearest = (to: Figure, pool: Figure[]) => pool.sort((x, y) => Math.abs(cy(x) - cy(to)) - Math.abs(cy(y) - cy(to)))[0] ?? null;
  const cands: (Checked & { score: number })[] = [];
  for (const a of figs) {
    if (a.pct) continue;
    const a100 = a.int * 100 + (a.dec ? Number(a.dec.padEnd(2, '0')) : 0);
    if (a100 % P100 !== 0) continue;
    const n = a100 / P100;
    // one share at the allocation price is the price column itself, not an allocation
    if (n < 2 || n > total) continue;
    const left = figs.filter((f) => f !== a && f.x1 <= a.x0 + 1 && near(f, a));
    const s = nearest(a, left.filter((f) => isShares(f, n)));
    const p = nearest(a, left.filter((f) => isPct(f, n) && (!s || !f.words.some((w) => s.words.includes(w)))));
    if (!s && !p) continue;
    cands.push({ page: pi, c: cy(s ?? p!), shares: n, s, p, a, score: s && p ? 3 : s ? 2.5 : 2 });
  }
  for (const s of figs) {
    if (s.dec !== null || s.pct || s.int < 2 || s.int > total) continue;
    const p = nearest(s, figs.filter((f) => f !== s && f.x0 >= s.x1 - 1 && near(f, s) && isPct(f, s.int)));
    if (p) cands.push({ page: pi, c: cy(s), shares: s.int, s, p, a: null, score: 1.5 });
  }
  cands.sort((x, y) => y.score - x.score || y.shares - x.shares);
  const used = new Set<Word>();
  const out: Checked[] = [];
  for (const k of cands) {
    const ws = [k.s, k.p, k.a].flatMap((f) => f?.words ?? []);
    if (ws.some((w) => used.has(w)) || out.some((o) => Math.abs(o.c - k.c) < tol)) continue;
    ws.forEach((w) => used.add(w));
    out.push({ page: k.page, c: k.c, shares: k.shares, s: k.s, p: k.p, a: k.a });
  }
  return out;
}

interface PageWork {
  page: ParsedPage;
  /** height of the page's text */
  H: number;
  words: Word[];
  cy: (o: { c: number; x0: number }) => number;
  rows: Checked[];
  /** vertical centres of the lines that begin with the word "Total" */
  marks: number[];
}

function workOn(page: ParsedPage, pi: number, P100: number, total: number): PageWork {
  const words = wordsOf(page, pi);
  const H =
    median(
      page.lines
        .flatMap((l) => l.cells)
        .filter((c) => /[A-Za-z0-9]{3}/.test(c.text))
        .map((c) => c.h),
    ) || 8;
  const figs = figuresOf(words, H);
  const tol = 0.7 * H;
  let rows = checkedOn(figs, (o) => o.c, tol, P100, total, pi);
  // what is left of the page's skew, from rows whose shares and amount both agree.
  // If tight tolerance yields fewer than 3 pairs (a skewed scan where Δy exceeds 0.7*H across the
  // wide table gap), bootstrap the slope from a wider tolerance strictly gated by exact arithmetic.
  const slopeOf = (rs: Checked[]) => {
    const sl = rs.filter((r) => r.s && r.a && r.a.x0 - r.s.x0 > 40).map((r) => (r.a!.c - r.s!.c) / (r.a!.x0 - r.s!.x0));
    return sl.length >= 3 ? median(sl) : 0;
  };
  let m = slopeOf(rows);
  if (m === 0) m = slopeOf(checkedOn(figs, (o) => o.c, 1.6 * H, P100, total, pi));
  const slope = Math.abs(m) < 0.05 ? m : 0;
  const cy = (o: { c: number; x0: number }) => o.c - slope * o.x0;
  if (slope) rows = checkedOn(figs, cy, tol, P100, total, pi);
  // "Total" as the first word of a line, left of the figures (the column heading "Total Amount" is not one)
  const figLeft = Math.min(Infinity, ...rows.map((r) => (r.s ?? r.p ?? r.a!).x0));
  const marks: number[] = [];
  page.lines.forEach((_, li) => {
    const ws = words.filter((w) => w.line === li);
    const i = ws.findIndex((w) => /[A-Za-z]/.test(w.text));
    if (i < 0 || !/^[^A-Za-z0-9]*total[^A-Za-z0-9]*$/i.test(ws[i].text) || ws[i].x1 >= figLeft) return;
    if (ws[i + 1] && /^(?:amount|no|number|allocation|allotment|shares?|equity|of|bid|price|value)\b/i.test(ws[i + 1].text)) return;
    marks.push(cy(ws[i]));
  });
  return { page, H, words, cy, rows, marks };
}

interface Region {
  rows: Checked[];
  /** the total line that ends it, where its figures agree */
  end: Checked | null;
  /** page and height of what ends it; null at the end of the letter */
  endAt: { page: number; c: number } | null;
}

/** One printed line of the name column; `row` is set on the line a row's figures stand on. */
interface VLine {
  c: number;
  words: Word[];
  row: Checked | null;
  /** a column heading, or text running across the columns: not part of a name, and the table's names stop at it */
  stop?: boolean;
}

/** The name-column lines of one page of a table, as a run for the shared row-layout logic. */
interface NameRun {
  region: Region;
  w: PageWork;
  V: VLine[];
  values: number[];
  run: Run;
}

/** a line that begins with one of these carries on a name begun above it */
const NAME_ENDING = /^(?:Private\s+Limited|Limited|Ltd\.?|LLP|LLC|PLC|Inc\.?|L\.P\.|Pvt\.?|Scheme)\b/i;
/** the heading of the name column, or a sentence of the letter, in the name column */
const NOT_A_NAME = /^(?:Name\b|S\.?\s?No\b|Sr\.?\s?No\b|Sl\.?\s?No\b|Out of the total|All capitali[sz]ed|Set forth)|\bName of\b/i;
const lineText = (l: VLine) =>
  l.words
    .map((x) => x.text.replace(/^[|[\]{}]+|[|[\]{}]+$/g, ''))
    .filter(Boolean)
    .join(' ');

/** The lines of the name column around a table's rows, page by page: the words left of the shares column. */
function nameRuns(region: Region, work: PageWork[]): NameRun[] {
  const out: NameRun[] = [];
  for (const pi of [...new Set(region.rows.map((r) => r.page))]) {
    const w = work[pi];
    const rows = region.rows.filter((r) => r.page === pi).sort((a, b) => b.c - a.c);
    const figureWords = new Set(w.rows.flatMap((r) => [r.s, r.p, r.a].flatMap((f) => f?.words ?? [])));
    // names end where the shares column begins; a shares figure in a cell of its own gives the truer edge
    const own = rows.filter((r) => r.s && r.s.words[0].k === 0).map((r) => r.s!.x0);
    const any = rows.map((r) => (r.s ?? r.p ?? r.a!).x0);
    const nameRight = Math.min(...(own.length ? own : any)) - 0.5;
    const endsHere = region.endAt && region.endAt.page === pi ? region.endAt.c : null;
    const reach = 6.5 * w.H; // three lines of a name above or below its figures
    const top = rows[0].c + reach;
    const bottom = endsHere !== null ? endsHere + 0.45 * w.H : rows[rows.length - 1].c - reach;
    const scanned = w.page.source === 'ocr';
    let ws = w.words.filter((x) => {
      const c = w.cy(x);
      if ((x.x0 + x.x1) / 2 >= nameRight || c >= top || c <= bottom || figureWords.has(x)) return false;
      if (HYPHEN.test(x.text)) return true;
      // a speck the scan read as a word: far smaller than the page's text
      return /[A-Za-z0-9]/.test(x.text) && !(x.k === 0 && x.h < 0.45 * w.H);
    });
    // on a page with a text layer, a line with words past the name column that carries no figures
    // of a row is a heading or a sentence running across the columns
    const figLines = new Set([...figureWords].map((x) => x.line));
    const acrossLine = (li: number) => !scanned && !figLines.has(li) && w.words.some((x) => x.line === li && (x.x0 + x.x1) / 2 >= nameRight && !figureWords.has(x) && /[A-Za-z]{3}/.test(x.text));
    // the serial numbers stand left of where the names begin, measured on the table's own lines
    // (between its first and last row) so that a sentence above it does not move the edge
    const nameWord = (x: Word) => /[A-Za-z]{3}/.test(x.text) && !acrossLine(x.line);
    const within = ws.filter((x) => nameWord(x) && w.cy(x) <= rows[0].c + 0.5 * w.H && w.cy(x) >= rows[rows.length - 1].c - 0.5 * w.H);
    const nameLeft = Math.min(Infinity, ...(within.length ? within : ws.filter(nameWord)).map((x) => x.x0));
    ws = ws.filter((x) => !(x.x1 <= nameLeft - 0.5 && (SERIAL.test(x.text) || (x.text.match(/[A-Za-z0-9]/g) ?? []).length < 2)));
    // printed lines: words whose centres lie within half a text height of each other
    ws.sort((a, b) => w.cy(b) - w.cy(a));
    const clusters: VLine[] = [];
    let prev: number | null = null;
    for (const x of ws) {
      const c = w.cy(x);
      if (prev !== null && prev - c <= 0.45 * w.H) clusters[clusters.length - 1].words.push(x);
      else clusters.push({ c, words: [x], row: null });
      prev = c;
    }
    const lines = clusters.filter((k) => {
      k.c = median(k.words.map((x) => w.cy(x)));
      k.words.sort((a, b) => a.x0 - b.x0);
      // a serial number at the head of a line, or on a line of its own: it ends before the names
      // begin (a number in the name column, "SERIES 2", "FG2 110)", is the end of a name)
      while (k.words.length && SERIAL.test(k.words[0].text) && k.words[0].x1 <= nameLeft + 1) k.words.shift();
      if (!k.words.length) return false;
      if (!scanned) return true;
      // on a scan, a number alone on a line of the name column is a serial number printed apart
      // from its row, or a border read as a digit
      if (k.words.length === 1 && SERIAL.test(k.words[0].text)) return false;
      // on a scan, a line with no word of three characters and no word read with confidence is noise
      const solid = k.words.some((x) => (x.text.match(/[A-Za-z0-9]/g) ?? []).length >= 3);
      const sure = k.words.some((x) => (x.conf ?? 0) >= 60 && /[A-Za-z0-9]/.test(x.text));
      return solid || sure;
    });
    // headings, and on a page with a text layer words running on past the name column, are not names
    for (const k of lines) if (k.words.some((x) => acrossLine(x.line)) || NOT_A_NAME.test(lineText(k))) k.stop = true;
    // each row's figures stand on one of these lines, or on a line of their own
    for (const r of rows) {
      const k = lines.filter((l) => !l.row && !l.stop && Math.abs(l.c - r.c) <= 0.45 * w.H).sort((a, b) => Math.abs(a.c - r.c) - Math.abs(b.c - r.c))[0];
      if (k) k.row = r;
      else lines.push({ c: r.c, words: [], row: r });
    }
    const V = lines.sort((a, b) => b.c - a.c);
    const values = V.map((l, i) => (l.row ? i : -1)).filter((i) => i >= 0);
    // a name line above the first row or below the last is no further from its neighbour than the
    // lines inside the table are from theirs (a letter may set name lines a full line apart and the
    // figures half way between them)
    const gaps: number[] = [];
    for (let i = values[0]; i < values[values.length - 1]; i++) gaps.push(V[i].c - V[i + 1].c);
    const maxGap = gaps.length ? 1.15 * Math.max(...gaps) : 2.6 * w.H;
    const pre: number[] = [];
    for (let i = values[0] - 1; i >= 0 && !V[i].stop && pre.length < 3 && V[i].c - V[i + 1].c <= maxGap; i--) pre.unshift(i);
    const post: number[] = [];
    for (let i = values[values.length - 1] + 1; i < V.length && !V[i].stop && (endsHere !== null || (post.length < 3 && V[i - 1].c - V[i].c <= maxGap)); i++) post.push(i);
    const between = values.slice(0, -1).map((v, r) => {
      const ids: number[] = [];
      for (let i = v + 1; i < values[r + 1]; i++) if (!V[i].stop) ids.push(i);
      return ids;
    });
    // a line cannot begin a row when the line above it ends in a hyphen or an ampersand, or when it
    // begins with a hyphen or with the ending of a name ("Limited")
    const inTable = [...pre, ...values, ...between.flat(), ...post].sort((a, b) => a - b);
    const notFirst = new Set<number>();
    inTable.forEach((i, n) => {
      const t = lineText(V[i]);
      if (NAME_ENDING.test(t) || /^[-–—&]/.test(t)) notFirst.add(i);
      if (/[-–—&]$/.test(t) && n + 1 < inTable.length) notFirst.add(inTable[n + 1]);
    });
    out.push({
      region,
      w,
      V,
      values,
      // a scan's line positions are good to a few points only: spacing settles a layout when the
      // difference is larger than the height of the text
      run: { values, frag: values.map((i) => V[i].words.length > 0), pre, between, post, y: (i) => V[i].c, notFirst, minMargin: scanned ? w.H : undefined },
    });
  }
  return out;
}

interface Named {
  region: Region;
  rows: CheckedRow[];
  doubts: string[];
}

/** The rows of each table with their names. The layouts of all the tables are decided together: they are set alike. */
function nameTables(regions: Region[], work: PageWork[], price: number, total: number): Named[] {
  const runs = regions.flatMap((r) => nameRuns(r, work));
  const decided = decideLayouts(runs.map((x) => x.run));
  return regions.map((region) => {
    const doubts: string[] = [];
    const rows: CheckedRow[] = [];
    runs.forEach(({ region: of, w, V, values }, k) => {
      if (of !== region) return;
      const { rowsOf, doubt } = decided[k];
      if (doubt === 'two-layouts') doubts.push(`Page ${w.page.pageNo}: the lines of the investor names fit more than one row layout, and the spacing does not settle which; a name may hold a line of the row next to it`);
      if (doubt === 'no-layout') doubts.push(`Page ${w.page.pageNo}: the lines of the investor names do not fit a regular row layout; each line was given to the nearest row`);
      values.forEach((v, r) => {
        const c = V[v].row!;
        const mine = [...rowsOf[r].above, v, ...rowsOf[r].below];
        const nameWords = mine.flatMap((i) => V[i].words);
        const name = joinWrapped(mine.map((i) => lineText(V[i])))
          .replace(/^[^A-Za-z0-9(]+|[^A-Za-z0-9).]+$/g, '')
          .replace(/\s+/g, ' ');
        const confs = nameWords.filter((x) => x.conf !== null && /[A-Za-z0-9]/.test(x.text)).map((x) => x.conf!);
        const lineIds = [...new Set([...nameWords, ...[c.s, c.p, c.a].flatMap((f) => f?.words ?? [])].map((x) => x.line))].sort((a, b) => a - b);
        rows.push({
          name,
          shares: c.shares,
          pct: c.p ? c.p.int + (c.p.dec ? Number(c.p.dec) / 10 ** c.p.dec.length : 0) : Math.round((10000 * c.shares) / total) / 100,
          amount: c.a ? c.a.int + (c.a.dec ? Number(c.a.dec.padEnd(2, '0')) / 100 : 0) : Math.round(c.shares * price * 100) / 100,
          basis: c.s && c.p && c.a ? 'all' : c.s && c.a ? 'shares-amount' : c.a ? 'amount-pct' : 'shares-pct',
          page: w.page,
          lines: lineIds.map((i) => w.page.lines[i]),
          nameConf: confs.length ? confs.reduce((s, x) => s + x, 0) / confs.length : null,
        });
      });
    });
    if (rows.some((r) => !r.name)) doubts.push('A row of the allocation table has no name');
    return { region, rows, doubts };
  });
}

/**
 * The allocation table of an anchor letter, with every row checked by arithmetic against the
 * allocation price and the total allocated. Null when no run of checked rows, ended by a "Total"
 * line or by the end of the letter, adds up to that total.
 */
export function readCheckedAllocations(pages: ParsedPage[], price: number, total: number): CheckedResult {
  const P100 = Math.round(price * 100);
  if (!(P100 > 0) || !Number.isInteger(total) || total < 2) return { table: null, partial: null };
  const work = pages.map((p, pi) => workOn(p, pi, P100, total));

  // rows and total lines in reading order
  type Item = { page: number; c: number; row: Checked | null; isTotal: boolean };
  const items: Item[] = [];
  work.forEach((w, pi) => {
    // figures on a "Total" line are a total (of the table, or of a sub-table), never a row
    const totalRows = new Set<Checked>();
    for (const c of w.marks) {
      const r = w.rows.filter((x) => Math.abs(x.c - c) <= 0.7 * w.H).sort((a, b) => Math.abs(a.c - c) - Math.abs(b.c - c))[0];
      if (r) totalRows.add(r);
      else items.push({ page: pi, c, row: null, isTotal: true });
    }
    for (const r of w.rows) items.push({ page: pi, c: r.c, row: r, isTotal: r.shares === total || totalRows.has(r) });
  });
  items.sort((a, b) => a.page - b.page || b.c - a.c);

  const regions: Region[] = [];
  let cur: Checked[] = [];
  items.forEach((it, i) => {
    if (!it.isTotal) {
      cur.push(it.row!);
      return;
    }
    // one anchor investor: its row carries the figures of the total, and the total line follows it
    if (it.row && !cur.length && items[i + 1]?.isTotal) {
      cur.push(it.row);
      return;
    }
    if (cur.length) regions.push({ rows: cur, end: it.row, endAt: { page: it.page, c: it.c } });
    cur = [];
  });
  if (cur.length) regions.push({ rows: cur, end: null, endAt: null });

  const sum = (r: Region) => r.rows.reduce((s, x) => s + x.shares, 0);
  const complete = regions.filter((r) => sum(r) === total);
  if (!complete.length) {
    const best = regions.filter((r) => sum(r) < total).sort((a, b) => b.rows.length - a.rows.length)[0];
    return { table: null, partial: best ? { rows: best.rows.length, shares: sum(best), pages: [...new Set(best.rows.map((r) => pages[r.page].pageNo))] } : null };
  }

  // the letter may print the table more than once (the letter and the board resolution attached to
  // it): the copy whose names were read best is used, and the others are compared with it
  const named = nameTables(complete, work, price, total);
  const quality = (n: Named) => {
    const confs = n.rows.map((r) => r.nameConf).filter((x): x is number => x !== null);
    return (n.doubts.length ? 0 : 1000) + (confs.length ? confs.reduce((s, x) => s + x, 0) / confs.length : 100);
  };
  const best = named.reduce((a, b) => (quality(b) > quality(a) ? b : a));
  const doubts = [...best.doubts];
  const copies: CheckedTable['copies'] = [];
  for (const n of named) {
    if (n === best) continue;
    const copyPages = [...new Set(n.rows.map((r) => r.page.pageNo))];
    if (n.rows.length === best.rows.length && n.rows.every((r, i) => r.shares === best.rows[i].shares)) {
      const same = n.rows.filter((r, i) => key(r.name) === key(best.rows[i].name)).length;
      const alike = n.rows.filter((r, i) => key(r.name) !== key(best.rows[i].name) && readAlike(r.name, best.rows[i].name)).length;
      copies.push({ pages: copyPages, sameNames: same, alikeNames: alike });
    } else doubts.push(`Another table on page ${copyPages.join(', ')} also adds up to the total allocated but lists different rows`);
  }
  const end = best.region.end;
  const totalLine =
    end && end.a && end.s && end.shares === total
      ? { page: pages[end.page], line: pages[end.page].lines[end.a.words[0].line], shares: total, amount: end.a.int + (end.a.dec ? Number(end.a.dec.padEnd(2, '0')) / 100 : 0) }
      : null;
  return { table: { rows: best.rows, total: totalLine, doubts, copies, scanned: best.rows.some((r) => r.page.source === 'ocr') }, partial: null };
}

/**
 * ROVER-style multi-view row fusion (Fiscus 1997) with exact algebraic oracle: combines
 * arithmetic-verified rows from the primary OCR view (`raw PSM 4`) and the companion view
 * (`thin-rules PSM 11`) by page and vertical position. Accepts the fused table ONLY when the
 * fused rows (with zero vertical overlaps) add up EXACTLY to `total`.
 */
export function readCheckedAllocationsFused(pages: ParsedPage[], altPages: ParsedPage[], price: number, total: number): CheckedResult {
  const P100 = Math.round(price * 100);
  if (!(P100 > 0) || !Number.isInteger(total) || total < 2 || pages.length !== altPages.length) return { table: null, partial: null };
  const priWork = pages.map((p, pi) => workOn(p, pi, P100, total));
  const altWork = altPages.map((p, pi) => workOn(p, pi, P100, total));

  type FusedRow = Checked & { view: 'pri' | 'alt'; H: number };
  type Item = { page: number; c: number; row: FusedRow | null; isTotal: boolean };
  const items: Item[] = [];
  for (let pi = 0; pi < pages.length; pi++) {
    const pw = priWork[pi];
    const aw = altWork[pi];
    const H = Math.max(pw.H, aw.H, 1);
    const merged: FusedRow[] = pw.rows.map((r) => ({ ...r, view: 'pri', H }));
    for (const r of aw.rows) {
      // keep primary row when both views verified the same vertical band (or same share count nearby)
      const overlaps = merged.some((m) => Math.abs(m.c - r.c) <= 0.85 * H || (m.shares === r.shares && Math.abs(m.c - r.c) <= 2.0 * H));
      if (!overlaps) merged.push({ ...r, view: 'alt', H });
    }
    const marks = [...pw.marks];
    for (const mc of aw.marks) if (!marks.some((x) => Math.abs(x - mc) <= 0.85 * H)) marks.push(mc);
    const totalRows = new Set<FusedRow>();
    for (const c of marks) {
      const r = merged.filter((x) => Math.abs(x.c - c) <= 0.7 * H).sort((a, b) => Math.abs(a.c - c) - Math.abs(b.c - c))[0];
      if (r) totalRows.add(r);
      else items.push({ page: pi, c, row: null, isTotal: true });
    }
    for (const r of merged) items.push({ page: pi, c: r.c, row: r, isTotal: r.shares === total || totalRows.has(r) });
  }
  items.sort((a, b) => a.page - b.page || b.c - a.c);

  type FRegion = { rows: FusedRow[]; end: FusedRow | null; endAt: { page: number; c: number } | null };
  const regions: FRegion[] = [];
  let cur: FusedRow[] = [];
  items.forEach((it, i) => {
    if (!it.isTotal) {
      cur.push(it.row!);
      return;
    }
    if (it.row && !cur.length && items[i + 1]?.isTotal) {
      cur.push(it.row);
      return;
    }
    if (cur.length) regions.push({ rows: cur, end: it.row, endAt: { page: it.page, c: it.c } });
    cur = [];
  });
  if (cur.length) regions.push({ rows: cur, end: null, endAt: null });

  const sum = (r: FRegion) => r.rows.reduce((s, x) => s + x.shares, 0);
  const complete = regions.filter((r) => sum(r) === total);
  if (!complete.length) {
    const best = regions.filter((r) => sum(r) < total).sort((a, b) => b.rows.length - a.rows.length)[0];
    return { table: null, partial: best ? { rows: best.rows.length, shares: sum(best), pages: [...new Set(best.rows.map((r) => pages[r.page].pageNo))] } : null };
  }

  // Pick best complete region (fewest alt substitutions, then most rows with total line)
  const region = complete.sort((a, b) => a.rows.filter((x) => x.view === 'alt').length - b.rows.filter((x) => x.view === 'alt').length)[0];
  const altCount = region.rows.filter((x) => x.view === 'alt').length;
  // Name rows from each view independently so word indices and line layouts remain coherent
  const priReg: Region = { rows: region.rows.filter((x) => x.view === 'pri'), end: region.end?.view === 'pri' ? region.end : null, endAt: region.endAt };
  const altReg: Region = { rows: region.rows.filter((x) => x.view === 'alt'), end: region.end?.view === 'alt' ? region.end : null, endAt: region.endAt };
  const namedPri = priReg.rows.length ? nameTables([priReg], priWork, price, total)[0] : { rows: [], doubts: [] };
  const namedAlt = altReg.rows.length ? nameTables([altReg], altWork, price, total)[0] : { rows: [], doubts: [] };
  const tagged = [
    ...namedPri.rows.map((row, idx) => ({ row, page: priReg.rows[idx].page, c: priReg.rows[idx].c })),
    ...namedAlt.rows.map((row, idx) => ({ row, page: altReg.rows[idx].page, c: altReg.rows[idx].c })),
  ].sort((a, b) => a.page - b.page || b.c - a.c);
  const end = region.end;
  const endPages = end?.view === 'alt' ? altPages : pages;
  const totalLine =
    end && end.a && end.s && end.shares === total
      ? { page: endPages[end.page], line: endPages[end.page].lines[end.a.words[0].line], shares: total, amount: end.a.int + (end.a.dec ? Number(end.a.dec.padEnd(2, '0')) / 100 : 0) }
      : null;
  const doubts = [...new Set([...namedPri.doubts, ...namedAlt.doubts])];
  return {
    table: {
      rows: tagged.map((t) => t.row),
      total: totalLine,
      doubts,
      copies: [],
      scanned: tagged.some((t) => t.row.page.source === 'ocr'),
      fusedFromAlt: altCount,
    },
    partial: null,
  };
}

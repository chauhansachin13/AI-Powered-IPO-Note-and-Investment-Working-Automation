// Rows of a table whose text column wraps over several lines while the figures stay on one line.
// Where the figure line sits against the wrapped text (at its top, middle or bottom) differs from
// document to document, so it is worked out from the lines themselves: a layout is possible when
// it leaves no text line over and no row without text. Where a run of rows allows several layouts,
// the document's other runs decide, and then the line spacing.

/** Where a row's figures sit against its wrapped text. */
export type Align = 'centre' | 'bottom' | 'top';
export const ALIGNS: Align[] = ['centre', 'bottom', 'top'];

/** The text lines of one row, above and below its figure line (line numbers on the page). */
export interface RowLines {
  above: number[];
  below: number[];
}

/** A run of rows on one page: rows of one table and nothing else between its first and last line. */
export interface Run {
  /** line number of each row's figure line */
  values: number[];
  /** whether that line carries a piece of the row's text itself */
  frag: boolean[];
  /** text lines above the first figure line */
  pre: number[];
  /** between[r]: the text lines after figure line r and before figure line r + 1 */
  between: number[][];
  /** text lines below the last figure line */
  post: number[];
  /** y of a line of the run's page */
  y: (i: number) => number;
  /** text lines that can only continue a row begun above them (they carry on a cell that the figure line starts) */
  belowOnly?: Set<number>;
  /** lines that cannot be the first line of a row (their text carries on a sentence begun on the line before) */
  notFirst?: Set<number>;
  /**
   * How far apart the spacing scores of the two best layouts must be for the spacing to settle the
   * layout. 0.2 pt by default, for positions taken from a text layer; a scanned page's line
   * positions are only good to a few points, so its runs ask for more.
   */
  minMargin?: number;
}

/**
 * The text lines of each row under a layout; null when the layout does not fit the run.
 * `exact` also rejects a centred layout that leaves text lines over below the last row (for tables
 * whose end is known, so that nothing below the last figure line can be anything but row text).
 */
export function fitLayout(run: Run, align: Align, exact = false): RowLines[] | null {
  const rowsOf = fitLines(run, align, exact);
  if (!rowsOf) return null;
  const only = run.belowOnly;
  if (only && rowsOf.some((x) => x.above.some((i) => only.has(i)))) return null;
  const notFirst = run.notFirst;
  if (notFirst && rowsOf.some((x, r) => notFirst.has(x.above.length ? x.above[0] : run.values[r]))) return null;
  return rowsOf;
}

function fitLines(run: Run, align: Align, exact: boolean): RowLines[] | null {
  const n = run.values.length;
  if (align === 'bottom') {
    if (run.post.length || !run.frag.every(Boolean)) return null;
    return run.values.map((_, r) => ({ above: r === 0 ? run.pre : run.between[r - 1], below: [] }));
  }
  if (align === 'top') {
    if (run.pre.length || !run.frag.every(Boolean)) return null;
    return run.values.map((_, r) => ({ above: [], below: r === n - 1 ? run.post : run.between[r] }));
  }
  const out: RowLines[] = [];
  let above = run.pre;
  for (let r = 0; r < n; r++) {
    const avail = r === n - 1 ? run.post : run.between[r];
    if (avail.length < above.length || (!above.length && !run.frag[r])) return null;
    out.push({ above, below: avail.slice(0, above.length) });
    above = avail.slice(above.length);
  }
  return exact && above.length ? null : out;
}

/** How clearly the line spacing separates rows under a layout: the smallest gap between rows less the largest gap inside one. */
export function spacingScore(run: Run, rowsOf: RowLines[]): number {
  const owner = new Map<number, number>();
  rowsOf.forEach((x, r) => [...x.above, run.values[r], ...x.below].forEach((i) => owner.set(i, r)));
  const idx = [...owner.keys()].sort((a, b) => a - b);
  const inside: number[] = [];
  const across: number[] = [];
  for (let k = 1; k < idx.length; k++) (owner.get(idx[k]) === owner.get(idx[k - 1]) ? inside : across).push(run.y(idx[k - 1]) - run.y(idx[k]));
  return inside.length && across.length ? Math.min(...across) - Math.max(...inside) : 0;
}

export interface LayoutDecision {
  rowsOf: RowLines[];
  /** 'two-layouts': several layouts fit and the spacing does not settle which; 'no-layout': none fits, each text line went to the nearest row */
  doubt: 'two-layouts' | 'no-layout' | null;
}

/** The row layout of each run of one document (all its tables of one kind, across pages). */
export function decideLayouts(runs: Run[], exact = false): LayoutDecision[] {
  type Fit = { align: Align; rowsOf: RowLines[] };
  const fits = runs.map((run) => ALIGNS.map((align) => ({ align, rowsOf: fitLayout(run, align, exact) })).filter((x): x is Fit => x.rowsOf !== null));
  // a run that only one layout fits says how the document sets its rows
  const votes: Record<Align, number> = { centre: 0, bottom: 0, top: 0 };
  for (const f of fits) if (f.length === 1) votes[f[0].align]++;
  const docAlign = ALIGNS.filter((a) => votes[a] > 0).sort((a, b) => votes[b] - votes[a])[0] ?? null;
  return runs.map((run, k): LayoutDecision => {
    const f = fits[k];
    const distinct = f.filter((x, j) => f.findIndex((y) => JSON.stringify(y.rowsOf) === JSON.stringify(x.rowsOf)) === j);
    if (distinct.length === 1) return { rowsOf: distinct[0].rowsOf, doubt: null };
    if (distinct.length > 1) {
      const byDoc = docAlign ? f.find((x) => x.align === docAlign) : undefined;
      if (byDoc) return { rowsOf: byDoc.rowsOf, doubt: null };
      const scored = distinct.map((x) => ({ ...x, score: spacingScore(run, x.rowsOf) })).sort((a, b) => b.score - a.score);
      return { rowsOf: scored[0].rowsOf, doubt: scored[0].score - scored[1].score < (run.minMargin ?? 0.2) ? 'two-layouts' : null };
    }
    // no layout accounts for every line: each text line goes to the nearest row
    const rowsOf: RowLines[] = run.values.map(() => ({ above: [], below: [] }));
    const loose = [...run.pre, ...run.between.flat(), ...run.post];
    for (const i of loose) {
      let best = 0;
      run.values.forEach((v, r) => {
        if (Math.abs(run.y(v) - run.y(i)) < Math.abs(run.y(run.values[best]) - run.y(i))) best = r;
      });
      // a line that can only continue a row goes to the row that begins above it
      if (run.belowOnly?.has(i) && run.values[best] > i) {
        const before = run.values.map((v, r) => ({ v, r })).filter((x) => x.v < i);
        if (before.length) best = before[before.length - 1].r;
      }
      (i < run.values[best] ? rowsOf[best].above : rowsOf[best].below).push(i);
    }
    return { rowsOf, doubt: loose.length ? 'no-layout' : null };
  });
}

/** Text fragments in reading order as one text: a fragment ending in a word-hyphen ("LONG-") continues the same word. */
export function joinWrapped(parts: string[]): string {
  return parts
    .filter(Boolean)
    .reduce((acc, p) => (acc && /[A-Za-z0-9]-$/.test(acc) ? acc + p : acc ? `${acc} ${p}` : p), '')
    .replace(/\s+[-.]\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

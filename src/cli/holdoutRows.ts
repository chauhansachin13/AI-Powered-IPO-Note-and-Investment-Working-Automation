// The summary table of the holdout report, one row per case. scripts/accuracy-gate.mjs reads these
// rows back (parseHoldout), so the two are tested together.

export interface SummaryCounts {
  name: string;
  /** gold values */
  n: number;
  correct: number;
  /** wrong while presented as reliable */
  wrong: number;
  /** wrong and flagged low-confidence */
  wrongFlagged: number;
  conflict: number;
  missing: number;
  /** price-dependent values that hold neither the cap nor the floor figure, of all such values */
  pdWrong: number;
  pdN: number;
  /** values flagged by a plausibility rule (kept, marked low-confidence): right and wrong */
  flaggedRight: number;
  flaggedWrong: number;
}

const pct = (a: number, b: number) => (b ? ((a / b) * 100).toFixed(1) : '0.0');

export const SUMMARY_HEAD = [
  '| Case | Gold values | Correct | Wrong (reliable) | Wrong (flagged) | Disagree | Missing | Price-dependent values wrong | Flagged by a plausibility rule |',
  '|---|---|---|---|---|---|---|---|---|',
];

export function summaryRow(s: SummaryCounts): string {
  return `| ${s.name} | ${s.n} | ${s.correct} (${pct(s.correct, s.n)}%) | ${s.wrong} | ${s.wrongFlagged} | ${s.conflict} | ${s.missing} | ${s.pdWrong} of ${s.pdN} | ${s.flaggedRight} right, ${s.flaggedWrong} wrong |`;
}

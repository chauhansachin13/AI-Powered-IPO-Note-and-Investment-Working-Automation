// Abridged prospectus: the memorandum of the prospectus's salient features that goes out with the
// application form. SEBI's format makes it repeat the issuer's main figures in two tables, the
// summary of restated financial information and the key performance indicators.
//
// It is read by the summary-table reader alone (summaryTables.ts): every figure here is a second
// reading of a figure the prospectus prints in its statements and ratios, taken from another
// document, another table and another reader. Its share tables are not read: the shareholding it
// prints is on a fully diluted basis, which is another count than the shares before the offer.

import { readSummaryTables } from './summaryTables';
import { litigationSummary } from './litigation';
import type { ExtractContext } from './common';

/** Below the prospectus's own statements (0.97, 0.95) and its ratio tables, so that the prospectus stays the first reading. */
export const ABRIDGED_CONFIDENCE = 0.92;

export function extractAbridged(ctx: ExtractContext): void {
  const n = readSummaryTables(ctx, ctx.parsed.pages, {
    locator: 'Abridged prospectus: summary of financial information',
    kpiLocator: 'Abridged prospectus: key performance indicators',
    confidence: ABRIDGED_CONFIDENCE,
  });
  if (!n) ctx.notes.push('No table of this abridged prospectus could be read as its summary of financial information or its key performance indicators: nothing was taken from it.');
  else ctx.notes.push(`${n} figures read from the summary of financial information and the key performance indicators, as second readings of the prospectus's figures.`);
  // the SEBI summary of outstanding litigation, which the prospectus may not repeat
  litigationSummary(ctx, 'Abridged prospectus', ctx.parsed.pages, ABRIDGED_CONFIDENCE - 0.07);
}

/**
 * Policies in several parts: limits for mainboard issues apart from those for SME issues, regulatory
 * ceilings apart from the bank's own limits, and the conditions a person looks into.
 */
import { describe, expect, it } from 'vitest';
import { DEV_PARTS, LOCKED_PARTS, scoreParts } from './policyBench/parts';
import { headingOf, policyParts } from '../src/engine/extract/policyParts';
import { extractPolicy } from '../src/engine/extract/policy';
import { newContext } from '../src/engine/extract/common';
import { toParsed } from './policyBench/run';
import type { SourceDocument } from '../src/engine/types';

const read = (lines: string[]) => {
  const ctx = newContext({ docId: 'b', key: 'S1', fileName: 'policy.pdf', docType: 'INVESTMENT_POLICY' } as unknown as SourceDocument, toParsed({ name: 't', want: {}, pages: [lines] }));
  extractPolicy(ctx);
  return ctx;
};

describe('a policy in several parts', () => {
  it('reads the limits of the board of the case, with no wrong value and no false pass', () => {
    expect(scoreParts(DEV_PARTS)).toMatchObject({ right: 37, wrong: 0, falsePass: 0, checksRight: 21 });
    expect(scoreParts(LOCKED_PARTS)).toMatchObject({ right: 28, wrong: 0, falsePass: 0, checksRight: 16 });
  }, 120000);
  it('opens a part at a heading only, never at a sentence that names the board or a committee', () => {
    for (const t of ['A separate SME IPO committee is to be set up.', 'SME IPO Committee', 'SME issues need a float of 20%']) expect(policyParts(toParsed({ name: 't', want: {}, pages: [[t, 'Free float at least 10%.']] }).pages).boards.size, t).toBe(0);
    expect(headingOf('vii. Equity - SME IPOs')?.level).toBe(5);
  });
  it('never says a condition is not in the policy when its words are there and its figure is not read', () => {
    const ctx = read(['IPO policy', 'SME ISSUES', 'The issuer must have no default on its dues in the years prior to listing.']);
    const notes = (ctx.fieldNotes ?? []).filter((n) => n.keys.includes('pol.defaultYears'));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ board: 'SME' });
    expect(notes[0].absent).toBeUndefined();
  });
  it('does not take an alert level, or a profit asked of the bank, for a limit on the issuer', () => {
    const ctx = read(['IPO policy', 'A stop loss of 5% from the acquisition price applies.', 'At 80% of the stop loss limit the committee is told.', 'The Bank made a net profit in the last 2 years.']);
    expect(ctx.out.filter((c) => c.fieldKey === 'pol.stopLossPct').map((c) => c.value)).toEqual([5]);
    expect(ctx.out.some((c) => c.fieldKey === 'pol.profitYears')).toBe(false);
  });
});

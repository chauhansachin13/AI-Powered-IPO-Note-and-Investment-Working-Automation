/** The second policy reader on made-up policies in tables, loose sentences and noisy scans. */
import { describe, expect, it } from 'vitest';
import { DEV } from './policyBench/dev';
import { score, toParsed } from './policyBench/run';
import { readPolicyRows } from '../src/engine/extract/policyRows';

const keyed = (lines: string[]) => readPolicyRows(toParsed({ name: 't', pages: [lines], want: {} })).reads.map((r) => [r.key, r.value]);

describe('the second policy reader', () => {
  it.each(DEV.map((p) => [p.name, p] as const))('reads no wrong limit and misses none: %s', (_n, p) => {
    expect(score(p).filter((r) => r.verdict === 'wrong' || r.verdict === 'missed')).toEqual([]);
  });
  it('does not read a rating from "ANNEX A - RATING SCALE"', () => {
    expect(keyed(['ANNEX A - LONG-TERM RATING SCALE'])).toEqual([]);
  });
  it('reads each figure of a sentence with its own words, and none in a condition', () => {
    expect(keyed(['IPO investment shall not exceed Rs. 315 crore in a financial year and shall not exceed Rs. 23 crore per issuer.'])).toEqual([['pol.annualLimit', 3150000000], ['pol.maxIssuer', 230000000]]);
    expect(keyed(['Where the holding of the Bank is below 6% no report is needed.'])).toEqual([]);
  });
  it('reads a limit stated as a share of net worth as a share, never as a rupee amount', () => {
    const r = readPolicyRows(toParsed({ name: 't', pages: [['Single scrip exposure\t9% of net worth', 'Free float\tMinimum 12%']], want: {} }));
    expect(r.reads.map((x) => x.key).sort()).toEqual(['pol.maxIssuerPct', 'pol.minFreeFloat']);
    expect(r.reads.find((x) => x.key === 'pol.maxIssuerPct')!.notes).toEqual(['Share of: net worth']);
  });
});

/**
 * The checks made only where a policy states them (30% holding, single and group borrower, defaulter
 * list), limits stated as a share of net worth, and the profit rule for technology-led issuers.
 */
import { describe, expect, it } from 'vitest';
import { DEV_CHECKS, runCheck, scoreChecks } from './policyBench/checks';
import { extractExposure } from '../src/engine/extract/exposure';
import { newContext } from '../src/engine/extract/common';
import { readPolicyRows } from '../src/engine/extract/policyRows';
import { toParsed } from './policyBench/run';
import type { ParsedDocument, SourceDocument } from '../src/engine/types';

const named = (n: string) => DEV_CHECKS.find((c) => c.name.startsWith(n))!;
const rec = (n: string, id: string) => runCheck(named(n)).policy.records.find((r) => r.ruleId === id)!;

describe('checks made only where the policy states them', () => {
  it('gives no false pass on the practice policies', () => {
    const t = scoreChecks(DEV_CHECKS);
    expect([t.falsePass, t.notMade]).toEqual([0, 0]);
    expect(t.right).toBeGreaterThanOrEqual(31);
  });
  it('does not hold up a policy that does not state them, and never records a defaulter result itself', () => {
    const res = runCheck(named('D1 '));
    expect(res.policy.summary.blockReasons.join(' ')).not.toMatch(/R1[4-7]/);
    expect(res.fields['chk.defaulter'].value).toBeNull();
  });
  it('tests the lower of an amount and a share of net worth, and says so', () => {
    const r8 = rec('D6 ', 'R8');
    expect([r8.status, r8.utilisation!.limit, r8.comparison]).toEqual(['fail', 160000000, null]);
    expect(r8.reasons.join(' ')).toMatch(/the lower one applies/);
  });
  it('names what is missing when the bank exposure is not in the data', () => {
    expect(rec('D3 ', 'R15').reasons.join(' ')).toMatch(/Not in the exposure data: Bank capital funds .*; Total exposure to the issuer/);
  });
  it('keeps a stop-loss stated in a row whose label names a kind of issuer', () => {
    const r = readPolicyRows(toParsed({ name: 't', want: {}, pages: [['Issue type\tTerms', 'SME issues\tStop loss of 5% below the acquisition price', 'Mainboard issues\tMaximum holding of the Bank 1% of equity']] }));
    expect(r.reads.map((x) => x.key)).toContain('pol.stopLossPct');
  });
  it('reads the capital base and the borrower exposure from the exposure workbook', () => {
    const cell = (c: number, v: string | number, r: number) => ({ c, v, text: String(v), addr: `${'AB'[c - 1]}${r}` });
    const rows = [['Item', 'Amount (Rs. crore)'], ['Tier I capital', 14000], ["Total exposure to the issuer's group", 75], ['Total exposure to the issuer', 40]].map((x, i) => ({ r: i + 1, cells: x.map((v, k) => cell(k + 1, v, i + 1)) }));
    const ctx = newContext({ docId: 'e', key: 'S1', fileName: 'e.xlsx', docType: 'EXPOSURE_SUMMARY' } as unknown as SourceDocument, { pages: [], warnings: [], structured: { kind: 'workbook', sheets: [{ name: 'S', rows }] } } as unknown as ParsedDocument);
    extractExposure(ctx);
    expect(Object.fromEntries(ctx.out.map((c) => [c.fieldKey, c.value]))).toEqual({ 'exp.capitalBase': 140000000000, 'exp.borrowerGroupTotal': 750000000, 'exp.borrowerTotal': 400000000 });
  });
});

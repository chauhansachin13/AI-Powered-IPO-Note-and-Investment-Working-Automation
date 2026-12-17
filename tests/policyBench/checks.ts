// Benchmark for the checks that depend on what a policy says: the 30% holding limit of the banking
// law, single and group borrower limits, the defaulter check, the different profit rule some policies
// have for technology-led issuers, and limits stated as a share of the bank's net worth.
//   npx tsx tests/policyBench/checks.ts dev|locked [--detail]
// Every policy is made up. Each is laid over the Tonbo reference case: proposal 19.99935 crore, net
// worth 16,000 crore, year to date 186.5, IPO book 142.3, industry 32, issuer 0 (all in crore).
// LOCKED was written with DEV, before the engine was changed, and the engine is never changed for a
// miss found there. A false pass is counted apart: it is the one error that could hurt.
import fs from 'node:fs';
import { runCase, type CaseData } from '../../src/engine/pipeline';
import { newContext } from '../../src/engine/extract/common';
import { extractPolicy } from '../../src/engine/extract/policy';
import { DEMO_USERS, makeEvent } from '../../src/engine/review/events';
import type { Candidate } from '../../src/engine/types';
import { toParsed } from './run';

interface Want { status: string; limitCr?: number; says?: RegExp }
export interface CheckCase {
  name: string;
  /** lines added to the ordinary policy; a tab separates table cells */
  add: string[];
  /** lines of the ordinary policy left out */
  drop?: RegExp;
  /** what a person records: field id to value */
  person?: Record<string, number | string>;
  want: Record<string, Want>;
}

const ORDINARY = [
  'INVESTMENT POLICY FOR PUBLIC ISSUES',
  'Version 3.1',
  'Effective date: 1 April 2026',
  '1. Eligibility',
  '1.1 The issuer shall be rated BBB- or above with a Stable outlook.',
  '1.2 The post-issue market capitalisation shall be at least Rs. 1,500 crore.',
  '1.3 The issuer shall have earned a net profit in each of the 3 preceding financial years.',
  '1.4 Post-issue free float shall be at least 10%.',
  "1.5 The Bank's holding in the issuer shall be less than 1% of post-issue capital.",
  '2. Limits',
  '2.1 IPO investment in any one industry or business group shall not exceed Rs. 90 crore.',
  '2.2 Investment in any single issuer shall not exceed Rs. 30 crore.',
  '2.3 Total IPO investment in a financial year shall not exceed Rs. 320 crore.',
  '2.4 The outstanding IPO book shall not exceed Rs. 480 crore at any time.',
  '2.5 Direct capital market exposure shall not exceed 20% of net worth and aggregate capital market exposure shall not exceed 40% of net worth.',
  '3. Monitoring',
  '3.1 A stop-loss of 5% from the acquisition price applies to every holding.',
];
const PASS: Want = { status: 'pass' };
const FAIL: Want = { status: 'fail' };
const ASK: Want = { status: 'manual-review' };
const NA: Want = { status: 'not-applicable' };

export const DEV_CHECKS: CheckCase[] = [
  { name: 'D1 silent policy', add: [], want: { R3: PASS, R5: PASS, R8: { status: 'pass', limitCr: 30 }, R14: NA, R15: NA, R16: NA, R17: NA } },
  {
    name: 'D2 all four stated, inputs given',
    add: ['4. Statutory limits', '4.1 In terms of Section 19(2) of the Banking Regulation Act, 1949, the Bank shall not hold shares in any company exceeding 30% of the paid-up share capital of that company or 30% of its own paid-up share capital and reserves, whichever is less.', '4.2 Exposure to a single borrower shall not exceed 20% of Tier I capital.', '4.3 Exposure to a group of connected borrowers shall not exceed 25% of Tier I capital.', '4.4 The issuer and its promoters shall not appear in the RBI list of wilful defaulters.'],
    person: { 'exp.capitalBase': 150000000000, 'exp.borrowerTotal': 4000000000, 'chk.defaulter': 'Not listed' },
    want: { R5: PASS, R14: PASS, R15: { status: 'pass', limitCr: 3000 }, R16: NA, R17: PASS },
  },
  {
    name: 'D3 all four stated, nothing recorded',
    add: ['4. Statutory limits', '4.1 Exposure to a single borrower shall not exceed 20% of Tier I capital.', '4.2 Exposure to a group of connected borrowers shall not exceed 25% of Tier I capital.', "4.3 The issuer's name shall be checked against the RBI defaulters list before investment."],
    want: { R14: NA, R15: ASK, R16: NA, R17: ASK },
  },
  {
    name: 'D4 breaches, table',
    add: ['Parameter\tLimit\tRemarks', 'Single borrower exposure\t15% of capital funds\tAll facilities', 'Group borrower exposure\t40% of capital funds\tAll facilities', 'Wilful defaulter check\tIssuer and directors not to be on the list\tBefore bidding'],
    person: { 'exp.capitalBase': 10000000000, 'exp.borrowerTotal': 1400000000, 'chk.defaulter': 'Listed' },
    want: { R15: { status: 'fail', limitCr: 150 }, R17: FAIL },
  },
  {
    name: 'D5 limits as a share of net worth',
    drop: /^2\.[1-4] /,
    add: ['5. Limits on net worth', '5.1 Investment in any single issuer shall not exceed 0.10% of net worth.', '5.2 Total IPO investment in a financial year shall not exceed 1.5% of net worth.', '5.3 The outstanding IPO book shall not exceed 1% of net worth at any time.', '5.4 IPO investment in any one industry or business group shall not exceed 0.40% of net worth.'],
    want: { R8: { status: 'fail', limitCr: 16 }, R9: { status: 'pass', limitCr: 240 }, R12: { status: 'fail', limitCr: 160 }, R6: { status: 'pass', limitCr: 64 } },
  },
  { name: 'D6 the lower of two', drop: /^2\.2 /, add: ["5.1 Investment in any single issuer shall not exceed Rs. 25 crore or 0.10% of the Bank's net worth, whichever is lower."], want: { R8: { status: 'fail', limitCr: 16 } } },
  { name: 'D7 the higher of two', drop: /^2\.2 /, add: ["5.1 Investment in any single issuer shall not exceed Rs. 25 crore or 0.10% of the Bank's net worth, whichever is higher."], want: { R8: { status: 'pass', limitCr: 25 } } },
  { name: 'D8 technology rule, ordinary rule not met', add: ['1.6 For technology-led companies, a net profit in the latest financial year is sufficient.'], person: { 'fin.pat@FY2024': -50000000 }, want: { R3: { status: 'manual-review', says: /technology/i } } },
  { name: 'D9 no technology rule, ordinary rule not met', add: [], person: { 'fin.pat@FY2024': -50000000 }, want: { R3: FAIL } },
  { name: 'D10 technology rule, ordinary rule met', add: ['1.6 For technology-led companies, a net profit in the latest financial year is sufficient.'], want: { R3: PASS } },
  { name: 'D11 limit named without a figure', add: ['4.1 Single borrower exposure shall be within the limit prescribed by RBI from time to time.'], want: { R15: ASK } },
  { name: 'D12 holding above 30%', add: ['4.1 As per Section 19 of the Banking Regulation Act the Bank shall not hold more than 30% of the paid-up share capital of any company.'], person: { 'exp.issuerShares': 40000000 }, want: { R5: FAIL, R14: FAIL } },
  {
    name: 'D13 issuer in a business group',
    add: ['4.1 The exposure ceiling is 20% of Tier I capital for a single borrower and 25% of Tier I capital for a group of borrowers.'],
    person: { 'issuer.group': 'Group A (name withheld)', 'exp.capitalBase': 10000000000, 'exp.borrowerTotal': 1000000000, 'exp.borrowerGroupTotal': 2490000000 },
    want: { R15: { status: 'pass', limitCr: 200 }, R16: { status: 'fail', limitCr: 250 } },
  },
];

export const LOCKED_CHECKS: CheckCase[] = [
  { name: 'L1 policy that mentions borrowers and technology in passing', add: ['6. General', '6.1 The Treasury Front Office shall use the technology platform approved by the Bank for bidding.', '6.2 Lending to borrowers is covered by the Credit Policy.'], want: { R3: PASS, R5: PASS, R14: NA, R15: NA, R16: NA, R17: NA } },
  {
    name: 'L2 loose sentences',
    add: ['Regulatory ceilings', 'Shareholding in any company, whether as pledgee, mortgagee or absolute owner, is restricted to thirty per cent (30%) of the paid-up share capital of the company or 30% of the paid-up capital and reserves of the Bank, whichever is lower.', 'Aggregate exposure to an individual borrower is capped at 15% of capital funds.', 'For borrowers belonging to one group the cap is 40% of capital funds.', 'No investment shall be made where the issuer, its promoters or directors have been declared wilful defaulters by any bank.'],
    person: { 'exp.capitalBase': 120000000000, 'exp.borrowerTotal': 0, 'chk.defaulter': 'Not listed' },
    want: { R5: PASS, R14: PASS, R15: { status: 'pass', limitCr: 1800 }, R16: NA, R17: PASS },
  },
  {
    name: 'L3 table, net worth base, exposure not recorded',
    add: ['Sr\tNorm\tPrescribed level', '1\tStatutory shareholding (BR Act)\tNot above 30% of paid-up capital of the investee', '2\tSingle counterparty\tMaximum 20% of eligible capital base', '3\tGroup of connected counterparties\tMaximum 25% of eligible capital base', '4\tDefaulter list\tCheck of CIBIL and RBI defaulter lists is mandatory'],
    want: { R5: PASS, R14: PASS, R15: ASK, R16: NA, R17: ASK },
  },
  { name: 'L4 borrower limit breached', add: ['7.1 The total of credit and investment exposure to any single borrower will be limited to 20 per cent of Tier 1 capital.'], person: { 'exp.capitalBase': 5000000000, 'exp.borrowerTotal': 990000000 }, want: { R15: { status: 'fail', limitCr: 100 } } },
  {
    name: 'L5 shares of net worth, table',
    drop: /^2\.[1-4] /,
    add: ['Limit\tLevel\tReview', 'Per issuer\t0.15% of net worth\tQuarterly', 'In a financial year\t1.25% of net worth\tQuarterly', 'IPO portfolio outstanding\t2% of net worth\tQuarterly', 'Per industry / group\t0.30% of net worth\tQuarterly'],
    want: { R8: { status: 'pass', limitCr: 24 }, R9: { status: 'fail', limitCr: 200 }, R12: { status: 'pass', limitCr: 320 }, R6: { status: 'fail', limitCr: 48 } },
  },
  { name: 'L6 the lower of two, share first', drop: /^2\.3 /, add: ['7.1 The annual IPO investment limit shall be 1.2% of the net worth of the Bank or Rs. 250 crore, whichever is less.'], want: { R9: { status: 'fail', limitCr: 192 } } },
  { name: 'L7 two limits with no word on which applies', drop: /^2\.4 /, add: ['7.1 The outstanding IPO book shall be within Rs. 200 crore and 1% of net worth.'], want: { R12: { status: 'fail', limitCr: 160 } } },
  { name: 'L8 share of capital funds, base not recorded', drop: /^2\.2 /, add: ['7.1 Investment in a single issuer shall not exceed 0.5% of capital funds.'], want: { R8: ASK } },
  { name: 'L9 new-age rule, ordinary rule not met', add: ['Digital and new-age companies without a three-year profit record may be considered if they have earned a profit in one of the last three years.'], person: { 'fin.pat@FY2025': -10000000 }, want: { R3: ASK } },
  { name: 'L10 SME rule is no technology rule', add: ['1.6 For SME issues, profit in the latest 2 financial years is sufficient.'], person: { 'fin.pat@FY2024': -50000000 }, want: { R3: FAIL } },
  { name: 'L11 defaulter check recorded in other words', add: ['The names of the company and its directors shall not figure in the caution list or wilful defaulter list of RBI.'], person: { 'chk.defaulter': 'Pending with Mid Office' }, want: { R17: ASK } },
  { name: 'L12 group borrower limit only, group known', add: ['7.1 Group borrower exposure: not more than 25% of Tier I capital.'], person: { 'issuer.group': 'Group A (name withheld)', 'exp.capitalBase': 20000000000, 'exp.borrowerGroupTotal': 3000000000 }, want: { R15: NA, R16: { status: 'pass', limitCr: 500 } } },
];

const analyst = DEMO_USERS.find((u) => u.role === 'analyst')!;
export function runCheck(c: CheckCase) {
  const data = JSON.parse(fs.readFileSync('public/cases/tonbo/case.json', 'utf8')) as CaseData;
  const pol = data.docs.find((d) => d.docType === 'INVESTMENT_POLICY')!;
  const ctx = newContext({ ...pol }, toParsed({ name: c.name, want: {}, pages: [[...ORDINARY.filter((l) => !c.drop?.test(l)), ...c.add]] }));
  extractPolicy(ctx);
  const neu: CaseData = { ...data, candidates: [...data.candidates.filter((x) => x.citation.docId !== pol.docId), ...(ctx.out as Candidate[])], fieldNotes: { ...data.fieldNotes, [pol.docId]: ctx.fieldNotes ?? [] } };
  const ev = [...data.events];
  for (const [id, after] of Object.entries(c.person ?? {})) ev.push(makeEvent(ev, 'analyst-input', analyst, { at: '2026-10-14T12:00:00+05:30', target: { kind: 'field', id }, after, reason: 'Recorded for the benchmark', source: 'Made-up record', payload: {} }));
  return runCase(neu, ev);
}

export function scoreChecks(set: CheckCase[], detail = false) {
  const t = { right: 0, n: 0, falsePass: 0, notMade: 0 };
  for (const c of set) {
    const res = runCheck(c);
    let ok = 0;
    for (const [id, w] of Object.entries(c.want)) {
      t.n++;
      const r = res.policy.records.find((x) => x.ruleId === id);
      const limit = r?.utilisation?.limit;
      const good = !!r && r.status === w.status && (w.limitCr === undefined || (limit !== undefined && Math.abs(limit / 1e7 - w.limitCr) < 1e-6)) && (!w.says || w.says.test(r.reasons.join(' ')));
      if (good) { ok++; t.right++; } else {
        if (!r) t.notMade++;
        else if (r.status === 'pass' && w.status !== 'pass') t.falsePass++;
        if (detail) console.log(`    ${id} want ${w.status}${w.limitCr !== undefined ? ` at ${w.limitCr} cr` : ''}, got ${r ? `${r.status}${limit !== undefined ? ` at ${limit / 1e7} cr` : ''}: ${r.reasons.join(' | ').slice(0, 230)}` : 'no such check'}`);
      }
    }
    console.log(`${c.name.padEnd(62)} ${ok}/${Object.keys(c.want).length}`);
  }
  console.log(`TOTAL right ${t.right}/${t.n} (${((100 * t.right) / t.n).toFixed(1)}%)  false pass ${t.falsePass}  check not made ${t.notMade}`);
  return t;
}
if (process.argv[1]?.replaceAll('\\', '/').endsWith('policyBench/checks.ts')) scoreChecks(process.argv[2] === 'locked' ? LOCKED_CHECKS : DEV_CHECKS, process.argv.includes('--detail'));

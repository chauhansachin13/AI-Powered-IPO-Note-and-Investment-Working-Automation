// Benchmark for policies in several parts: one set of limits for mainboard issues and another for SME
// issues, regulatory ceilings printed beside the bank's own limits, conditions on the bank itself,
// alert levels, and the eligibility conditions a person has to look into.
//   npx tsx tests/policyBench/parts.ts dev|locked [--detail]
// Every policy is made up, wording and figures. Each is laid over the Tonbo reference case, whose
// board is set to the one named. LOCKED was written with DEV, before the code was changed, and the
// code is never changed for a miss found there.
//   right: the one value expected (or none, where none is stated for that board); ask: several values
//   with the right one among them; wrong: another value alone, or a value where none is stated;
//   missed: no value. For a check, right is the status expected, and a pass that should not be one is
//   counted apart.
import fs from 'node:fs';
import { runCase, type CaseData } from '../../src/engine/pipeline';
import { newContext } from '../../src/engine/extract/common';
import { extractPolicy } from '../../src/engine/extract/policy';
import { DEMO_USERS, makeEvent } from '../../src/engine/review/events';
import type { Candidate } from '../../src/engine/types';
import { toParsed } from './run';

interface PartCase {
  name: string;
  board: 'MAINBOARD' | 'SME';
  pages: string[][];
  /** field id to value (amounts in crore); null: the policy states none for this board */
  want?: Record<string, number | string | null>;
  checks?: Record<string, string>;
  person?: Record<string, number | string>;
}

const A_MAIN = [
  'TREASURY INVESTMENT POLICY', 'Version 5.0', 'Effective date: 1 June 2026',
  'A. Mainboard IPOs', '1. The issuer shall be rated BBB or above with a Stable outlook.', '2. Post-issue market capitalisation shall be at least Rs. 1,400 crore.',
  '3. The issuer shall have earned a net profit in each of the 3 preceding years.', '4. Free float after the issue shall be at least 12%.', "5. The Bank's holding in the issuer shall be less than 2%.",
  'B. SME IPOs', '1. The issuer shall have earned a net profit in each of the 2 preceding years.', '2. Free float after the issue shall be at least 24%.', "3. The Bank's holding in the issuer shall be less than 6%.",
  'C. Risk control', '1. A stop-loss of 7% from the acquisition price applies to every holding.',
];
const A_REG = [
  'iii. Equity - Public issues', 'Regulatory ceiling:', "The investment in the equity of any single entity shall not exceed 12 per cent of the Bank's paid-up share capital and reserves.",
  "The equity investments in all entities together shall not exceed 25 per cent of the Bank's paid-up share capital and reserves.",
  'The Bank may hold less than 18 per cent of the equity capital of an entity without prior approval of the Reserve Bank, provided that:',
  '1) The capital ratio of the Bank stays above the minimum prescribed; and', '2) The Bank made a net profit in each of the 2 previous years.',
  'Internal limits:', "The outstanding IPO book is capped at 1.8% of the Bank's net worth, of which no more than 0.4% of net worth in any single IPO.",
  'Profitability', 'The issuer must be profitable for the last 4 years.', 'The issuer needs a track record of 6 years or more.', 'The company should have a minimum free float of 11% after the IPO.',
  'Holding of the Bank after the IPO should be less than 1.5% in any company.', 'IPO money placed in any one industry or group is limited to Rs. 70 crore.',
  'iv. Stop loss', 'The stop loss for IPO shares is 6% from the acquisition price.', 'Where losses reach 75% of the stop loss limits, the matter is placed before the Investment Committee.',
];
const COND = [
  '6. The issuer needs a track record of 5 years or more.', '7. There should be no material litigation against the issuer.', '8. The issuer should not have defaulted on its dues in the last 4 years.',
  '9. There is to be no conflict of interest between the issuer and the Bank.', '10. The shares shall be listed on a recognised stock exchange in India.',
];
const P = (key: string) => `pol.${key}`;

export const DEV_PARTS: PartCase[] = [
  { name: 'D1 two lettered parts, mainboard issue', board: 'MAINBOARD', pages: [A_MAIN], want: { [P('minRating')]: 'BBB', [P('minMcap')]: 1400, [P('profitYears')]: 3, [P('minFreeFloat')]: 12, [P('maxBankHolding')]: 2, [P('stopLossPct')]: 7 } },
  { name: 'D2 two lettered parts, SME issue', board: 'SME', pages: [A_MAIN], want: { [P('profitYears')]: 2, [P('minFreeFloat')]: 24, [P('maxBankHolding')]: 6, [P('stopLossPct')]: 7 } },
  { name: 'D3 regulatory ceilings beside the own limits', board: 'MAINBOARD', pages: [['Investment Policy', 'Version 2.2', 'Effective date: 4 May 2026'], A_REG], want: { [P('profitYears')]: 4, [P('minFreeFloat')]: 11, [P('maxBankHolding')]: 1.5, [P('maxIndustryGroup')]: 70, [P('ipoSubLimitPct')]: 1.8, [P('maxIssuerPct')]: 0.4, [P('stopLossPct')]: 6, [P('trackRecordYears')]: 6, [P('entityEquityPct')]: 12, [P('allEquityPct')]: 25 } },
  { name: 'D4 one table, a column for each board, mainboard issue', board: 'MAINBOARD', pages: [['IPO norms', 'Version 1.4', 'Effective date: 1 June 2026', 'Norm\tMainboard\tSME', 'Profit in preceding years\t3 years\t2 years', 'Minimum free float\t10%\t22%', "Bank's holding\tBelow 1%\tBelow 4%", 'Stop loss from acquisition price\t5%\t8%']], want: { [P('profitYears')]: 3, [P('minFreeFloat')]: 10, [P('maxBankHolding')]: 1, [P('stopLossPct')]: 5 } },
  { name: 'D5 the same table, SME issue', board: 'SME', pages: [['IPO norms', 'Version 1.4', 'Effective date: 1 June 2026', 'Norm\tMainboard\tSME', 'Profit in preceding years\t3 years\t2 years', 'Minimum free float\t10%\t22%', "Bank's holding\tBelow 1%\tBelow 4%", 'Stop loss from acquisition price\t5%\t8%']], want: { [P('profitYears')]: 2, [P('minFreeFloat')]: 22, [P('maxBankHolding')]: 4, [P('stopLossPct')]: 8 } },
  { name: 'D6 one sentence for SME issues, mainboard issue', board: 'MAINBOARD', pages: [['IPO policy', 'Version 1.1', 'Effective date: 1 June 2026', '1. Free float shall be at least 13%.', '2. For SME issues, free float shall be at least 26%.', '3. A stop-loss of 4% from cost applies to mainboard and SME shares.']], want: { [P('minFreeFloat')]: 13, [P('stopLossPct')]: 4 } },
  { name: 'D7 the same sentence, SME issue', board: 'SME', pages: [['IPO policy', 'Version 1.1', 'Effective date: 1 June 2026', '1. Free float shall be at least 13%.', '2. For SME issues, free float shall be at least 26%.', '3. A stop-loss of 4% from cost applies to mainboard and SME shares.']], want: { [P('minFreeFloat')]: 26, [P('stopLossPct')]: 4 } },
  { name: 'D8 a limit stated for SME issues only', board: 'MAINBOARD', pages: [['IPO policy', 'Version 1.1', 'Effective date: 1 June 2026', 'I. MAINBOARD ISSUES', '1. Free float shall be at least 13%.', 'II. SME ISSUES', '1. Post-issue market capitalisation shall be at least Rs. 60 crore.', '2. Free float shall be at least 26%.']], want: { [P('minFreeFloat')]: 13, [P('minMcap')]: null } },
  { name: 'D9 conditions a person looks into, nothing recorded', board: 'MAINBOARD', pages: [[...A_MAIN.slice(0, 9), ...COND]], want: { [P('profitYears')]: 3, [P('trackRecordYears')]: 5, [P('defaultYears')]: 4 }, checks: { R3: 'pass', R18: 'manual-review', R19: 'manual-review', R20: 'manual-review', R21: 'manual-review', R22: 'pass' } },
  { name: 'D10 the same, recorded by a person', board: 'MAINBOARD', pages: [[...A_MAIN.slice(0, 9), ...COND]], person: { 'chk.trackRecord': 'Met', 'chk.litigation': 'Not met', 'chk.pastDefault': 'Met', 'chk.conflict': 'Waiting for the reply of Compliance' }, checks: { R18: 'pass', R19: 'fail', R20: 'pass', R21: 'manual-review', R22: 'pass' } },
  { name: 'D11 a policy silent on all of them', board: 'MAINBOARD', pages: [A_MAIN.slice(0, 9)], checks: { R3: 'pass', R18: 'not-applicable', R19: 'not-applicable', R20: 'not-applicable', R21: 'not-applicable', R22: 'not-applicable', R23: 'not-applicable', R24: 'not-applicable' } },
  { name: 'D12 share of capital and reserves', board: 'MAINBOARD', pages: [[...A_MAIN.slice(0, 9), "6. The equity investment in any one company shall not exceed 10% of the Bank's paid-up capital and reserves, and equity investments in all companies shall not exceed 20% of the Bank's paid-up capital and reserves."]], person: { 'exp.equityTotal': 33000000000 }, checks: { R23: 'pass', R24: 'fail' } },
];

const L_TABLE = ['Example Bank - IPO participation norms', 'Version 7.3', 'Effective from 10 July 2026', 'Parameter\tMain board\tSME platform', 'Net profit\tLast 5 years\tLast 3 years', 'Public float after issue\tNot less than 14%\tNot less than 28%', "Share held by the Bank\tNot above 0.9%\tNot above 3%", 'Market capitalisation\tRs. 1,700 crore\tRs. 45 crore'];
const L_TWO = [
  'Policy on Primary Market Equity', 'Version 4.1', 'Effective date 2 March 2026',
  'Section 1 - Small and Medium Enterprise (SME) issues', '1.1 Profit after tax in the last two years.', '1.2 At least 30% of the capital with the public.', '1.3 Holding of the Bank up to 4.5% of the company.', '1.4 A record of operations of not less than 3 years.',
  'Section 2 - Main board issues', '2.1 Profit after tax in the last four years.', '2.2 At least 15% of the capital with the public.', '2.3 Holding of the Bank up to 1.2% of the company.', '2.4 A record of operations of not less than 7 years.', '2.5 Investment in a single issuer is limited to Rs. 33 crore.',
  'Section 3 - Monitoring', '3.1 Shares are sold when the price falls 9% below cost.', '3.2 An alert is raised at 80% of the stop-loss limit.',
];
const L_REG = [
  'Investment Policy', 'Version 9.0', 'Effective date 2 March 2026', 'COMMERCIAL PAPER', 'Rating of A1 or better. Maximum tenor one year.', 'PUBLIC ISSUES OF EQUITY', 'Statutory position:',
  "(a) Not more than 10 per cent of the Bank's paid-up share capital and reserves may be invested in the equity of one entity, and not more than 20 per cent in all entities.",
  '(b) A stake of 20 per cent or more in a company needs the prior approval of the Reserve Bank.', '(c) The Bank must have made a profit in the two preceding years.',
  'Internal ceilings:', 'The IPO portfolio at any time is limited to 2.5% of net worth, of which not more than 0.6% of net worth in a single issue.', 'Issuer requirements:', 'Profitable in each of the last 3 years.',
  'Free float of 17% or more.', 'Stake of the Bank to remain below 1.1% of the company.', 'No pending criminal or other material legal proceedings against the company.', 'No default to lenders in the past 5 years.',
  'The company is not a related party of the Bank, nor is there any other conflict of interest.',
];
export const LOCKED_PARTS: PartCase[] = [
  { name: 'L1 column for each board, mainboard issue', board: 'MAINBOARD', pages: [L_TABLE], want: { [P('profitYears')]: 5, [P('minFreeFloat')]: 14, [P('maxBankHolding')]: 0.9, [P('minMcap')]: 1700 } },
  { name: 'L2 column for each board, SME issue', board: 'SME', pages: [L_TABLE], want: { [P('profitYears')]: 3, [P('minFreeFloat')]: 28, [P('maxBankHolding')]: 3, [P('minMcap')]: 45 } },
  { name: 'L3 SME part first, mainboard issue', board: 'MAINBOARD', pages: [L_TWO], want: { [P('profitYears')]: 4, [P('minFreeFloat')]: 15, [P('maxBankHolding')]: 1.2, [P('trackRecordYears')]: 7, [P('maxIssuer')]: 33, [P('stopLossPct')]: 9 } },
  { name: 'L4 SME part first, SME issue', board: 'SME', pages: [L_TWO], want: { [P('profitYears')]: 2, [P('minFreeFloat')]: 30, [P('maxBankHolding')]: 4.5, [P('trackRecordYears')]: 3, [P('stopLossPct')]: 9 } },
  { name: 'L5 capitals for headings, statutory position', board: 'MAINBOARD', pages: [L_REG], want: { [P('profitYears')]: 3, [P('minFreeFloat')]: 17, [P('maxBankHolding')]: 1.1, [P('ipoSubLimitPct')]: 2.5, [P('maxIssuerPct')]: 0.6, [P('entityEquityPct')]: 10, [P('allEquityPct')]: 20, [P('defaultYears')]: 5 }, checks: { R19: 'manual-review', R20: 'manual-review', R21: 'manual-review', R22: 'not-applicable', R18: 'not-applicable' } },
  { name: 'L6 the same, recorded by a person', board: 'MAINBOARD', pages: [L_REG], person: { 'chk.litigation': 'Met', 'chk.pastDefault': 'Not met', 'chk.conflict': 'Met' }, checks: { R3: 'pass', R19: 'pass', R20: 'fail', R21: 'pass', R23: 'pass', R24: 'manual-review' } },
  { name: 'L7 words in passing state no condition', board: 'MAINBOARD', pages: [['IPO policy', 'Version 1.1', 'Effective date: 1 June 2026', '1. Free float shall be at least 13%.', '2. The note shall cover the track record of the promoters, litigation, and defaults if any.', '3. Members with a conflict of interest shall not vote.', '4. Listed and unlisted bonds are covered elsewhere.']], want: { [P('minFreeFloat')]: 13, [P('trackRecordYears')]: null, [P('defaultYears')]: null }, checks: { R18: 'not-applicable', R19: 'not-applicable', R20: 'not-applicable', R21: 'not-applicable', R22: 'not-applicable' } },
  { name: 'L8 SME named in a heading for both', board: 'MAINBOARD', pages: [['IPO policy', 'Version 1.1', 'Effective date: 1 June 2026', 'Mainboard and SME issues', 'Free float shall be at least 19%.', 'A stop loss of 3% from cost applies.', 'SME issues only', 'The Bank may hold up to 8% of the company.', 'Mainboard issues only', 'The Bank may hold up to 2% of the company.']], want: { [P('minFreeFloat')]: 19, [P('stopLossPct')]: 3, [P('maxBankHolding')]: 2 } },
];

const CR = new Set(['pol.minMcap', 'pol.maxIndustryGroup', 'pol.maxIssuer', 'pol.annualLimit', 'pol.ipoSubLimit']);
const analyst = DEMO_USERS.find((u) => u.role === 'analyst')!;
export function scoreParts(set: PartCase[], detail = false) {
  const t = { right: 0, ask: 0, wrong: 0, missed: 0, n: 0, checks: 0, checksRight: 0, falsePass: 0 };
  for (const c of set) {
    const data = JSON.parse(fs.readFileSync('public/cases/tonbo/case.json', 'utf8')) as CaseData;
    const pol = data.docs.find((d) => d.docType === 'INVESTMENT_POLICY')!;
    const ctx = newContext({ ...pol }, toParsed({ name: c.name, want: {}, pages: c.pages }));
    extractPolicy(ctx);
    const neu: CaseData = { ...data, baseParams: { ...data.baseParams, board: c.board }, candidates: [...data.candidates.filter((x) => x.citation.docId !== pol.docId), ...(ctx.out as Candidate[])], fieldNotes: { ...data.fieldNotes, [pol.docId]: ctx.fieldNotes ?? [] } };
    const ev = [...data.events];
    for (const [id, after] of Object.entries(c.person ?? {})) ev.push(makeEvent(ev, 'analyst-input', analyst, { at: '2026-10-14T12:00:00+05:30', target: { kind: 'field', id }, after, reason: 'Recorded for the benchmark', source: 'Made-up record', payload: {} }));
    const res = runCase(neu, ev);
    const line: string[] = [];
    let [ok, n] = [0, 0];
    for (const [id, w] of Object.entries(c.want ?? {})) {
      t.n++;
      n++;
      const r = res.fields[id];
      const show = (v: unknown) => String(CR.has(id) && typeof v === 'number' ? Math.round(v / 1e3) / 1e4 : v).toUpperCase();
      const vals = !r || r.status === 'missing' || r.status === 'not-applicable' ? [] : r.status === 'conflict' ? r.conflict!.values.map((v) => show(v.value)) : r.value === null ? [] : [show(r.value)];
      const want = String(w).toUpperCase();
      const v = w === null ? (vals.length ? 'wrong' : 'right') : !vals.length ? 'missed' : vals.includes(want) ? (vals.length === 1 ? 'right' : 'ask') : 'wrong';
      t[v]++;
      if (v === 'right') ok++;
      else line.push(`    ${v.padEnd(7)}${id.padEnd(22)}want ${w ?? 'none'} got ${vals.join(' / ') || '-'}`);
    }
    for (const [id, w] of Object.entries(c.checks ?? {})) {
      t.checks++;
      n++;
      const r = res.policy.records.find((x) => x.ruleId === id);
      if (r?.status === w) {
        t.checksRight++;
        ok++;
      } else {
        if (r?.status === 'pass') t.falsePass++;
        line.push(`    check  ${id.padEnd(22)}want ${w} got ${r ? `${r.status}: ${r.reasons.join(' | ').slice(0, 200)}` : 'no such check'}`);
      }
    }
    console.log(`${c.name.padEnd(62)} ${ok}/${n}`);
    if (detail) line.forEach((l) => console.log(l));
  }
  console.log(`TOTAL values right ${t.right}/${t.n}  ask ${t.ask}  wrong ${t.wrong}  missed ${t.missed}   checks right ${t.checksRight}/${t.checks}  false pass ${t.falsePass}`);
  return t;
}
if (process.argv[1]?.replaceAll('\\', '/').endsWith('policyBench/parts.ts')) scoreParts(process.argv[2] === 'locked' ? LOCKED_PARTS : DEV_PARTS, process.argv.includes('--detail'));

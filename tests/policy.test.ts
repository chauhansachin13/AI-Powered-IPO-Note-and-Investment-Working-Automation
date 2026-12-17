/**
 * A policy reader that works on a policy we did not write (WP6): clause references in other
 * numbering styles, thresholds in other wordings, a check of our own the policy has no clause on,
 * thresholds a person confirms or enters with their clause, and exposure figures confirmed current.
 * The policies here are made up; their figures are not any case's.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { terminateOcr, useNodePlatform } from '../src/cli/nodePlatform';
import { buildCaseData } from '../src/cli/buildCase';
import { runCase, type CaseData, type CaseResult } from '../src/engine/pipeline';
import { newContext } from '../src/engine/extract/common';
import { extractPolicy, readClauses } from '../src/engine/extract/policy';
import { evaluatePolicy } from '../src/engine/policy/engine';
import { DEMO_USERS, makeEvent } from '../src/engine/review/events';
import { generateOutputs } from '../src/engine/output';
import { resolveFields } from '../src/engine/resolve/reconcile';
import { Evaluator } from './helpers/xlformula';
import type { Candidate, FieldRecord, Line, ParsedDocument, ParsedPage, ReviewEvent, SourceDocument } from '../src/engine/types';

let y = 0;
function line(text: string, x = 72): Line {
  y -= 12;
  return { y: 760 + y, x0: x, x1: x + text.length * 5, h: 8, text, cells: [{ text, x0: x, x1: x + text.length * 5, y: 760 + y, h: 8 }] };
}
function page(pageNo: number, texts: string[], confidence = 91): ParsedPage {
  y = 0;
  const lines = texts.map((t) => line(t));
  return { pageNo, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'ocr', ocrConfidence: confidence, section: null };
}
const parsedOf = (pages: ParsedPage[]): ParsedDocument => ({ pages, warnings: [] }) as unknown as ParsedDocument;

/** "Para" references, lettered and roman items, worded thresholds, no IPO book and no age rule. */
const PARA = [
  page(1, [
    'INVESTMENT POLICY FOR IPO INVESTMENTS',
    'Version 6.4 Effective from 1 April 2026',
    'Northwind Bank | Treasury policy | Restricted | Page 1 of 2',
    'Para 4 Eligibility',
    '(a) Rating: The issuer shall be rated not below A- with a Stable outlook by a SEBI-registered credit',
    'rating agency.',
    '(b) Size: The issuer shall have a minimum post-issue market capitalisation of Rs. 1,750 crore at the',
    'upper end of the price band.',
    '(c) Profit: The issuer shall have earned a profit after tax in each of the preceding 4 financial years.',
    '(d) Float: Public shareholding after the issue shall be not less than 12 per cent of the paid-up capital.',
    '(e) Holding: The holding of the Bank in the issuer shall not exceed 0.75% of the post-issue paid-up capital.',
  ]),
  page(2, [
    'Para 5 Limits',
    '(a) Exposure to any one industry and to any one business group shall not exceed Rs. 40 crore.',
    '(b) Single issuer and annual limits:',
    '(i) The investment in any one issuer shall be capped at Rs. 20 crore in a financial year.',
    '(ii) The total IPO investment in a financial year shall not exceed Rs. 260 crore.',
    '(iii) Direct capital market exposure shall not exceed 18% of the net worth of the Bank; aggregate',
    'capital market exposure shall not exceed 35% of net worth.',
    'Para 6 Stop-loss: Every IPO holding shall be exited if its price falls by 7.5% from the acquisition',
    'price.',
    'Northwind Bank | Treasury policy | Restricted | Page 2 of 2',
  ]),
];

/** Deep decimal numbers under a worded section, a contents line, stray marks, a heading that ends a clause. */
const DECIMAL = [
  page(1, [
    'Contents 1. Purpose 2. Scope 7. Eligibility 9. Limits 10. Controls',
    'Clause 7 ELIGIBILITY',
    '7.1 Credit rating',
    '7.1.1 The issuer shall have a long-term rating of at least BBB+.',
    '7.1.2 The outlook on that rating shall be Positive.',
    '7.2 Market capitalisation: Rs. 3,150 crore or more after the issue, at the cap price.',
    '7.3 Profitability: profit after tax in each of the last two years.',
    '|',
    '7.4 Free float: not less than 15% of the post-issue capital.',
    '7',
  ]),
  page(2, [
    'Clause 9 LIMITS',
    '9.1 Holding: The holding of the Bank in an issuer shall be less than 1.6% of its post-issue capital.',
    '9.2 The IPO book outstanding at any time shall not exceed Rs. 640 crore.',
    '9.5 Limit utilisation shall be computed on exposure data not older than 21 days on the proposal date.',
    'ANNEX B - FORMS',
    'Form 9.4 Application: to be filled by the desk, Rs. 99 crore.',
  ]),
];

/** "4(a)" and "4 (b)" items, a roman item under a lettered one, (h) then (i) as letters, a "Section". */
const COMPOUND = [
  page(1, [
    '4. ELIGIBILITY',
    '4(a) The issuer shall carry a rating of BBB or above.',
    '4 (b) The post-issue market capitalisation shall be at least Rs. 2,400 crore.',
    '5. LIMITS',
    '5(c) Concentration:',
    '(iii) any one industry or group: not more than Rs. 45 crore;',
    'Section 7 Stop-loss: a stop-loss trigger of 6% below the acquisition price applies.',
    '8. OTHER MATTERS',
    '(g) Records shall be kept.',
    '(h) Reports shall be filed.',
    '(i) Exposure summaries shall be recent, normally within a month of the proposal.',
  ]),
];

const refsOf = (pages: ParsedPage[]) => readClauses(pages).map((c) => c.clause);
function readPolicy(pages: ParsedPage[], doc?: SourceDocument) {
  const d = (doc ? { ...doc } : { docId: 'pol', docType: 'INVESTMENT_POLICY', fileName: 'policy.pdf', pageCount: pages.length }) as SourceDocument;
  const ctx = newContext(d, parsedOf(pages));
  extractPolicy(ctx);
  const got = (key: string) => ctx.out.find((c) => c.fieldKey === key);
  return { ctx, got };
}

describe('clause references in other numbering styles', () => {
  it('reads "Para 4(a)", "Para 5(b)(ii)", "7.1.2", "Clause 7", "4(a)", "4(b)", "5(c)(iii)" and "Section 7" as printed', () => {
    expect(refsOf(PARA)).toEqual(['Para 4(a)', 'Para 4(b)', 'Para 4(c)', 'Para 4(d)', 'Para 4(e)', 'Para 5(a)', 'Para 5(b)', 'Para 5(b)(i)', 'Para 5(b)(ii)', 'Para 5(b)(iii)', 'Para 6']);
    expect(refsOf(DECIMAL)).toEqual(['7.1.1', '7.1.2', '7.2', '7.3', '7.4', '9.1', '9.2', '9.5']);
    expect(refsOf(COMPOUND)).toEqual(['4(a)', '4(b)', '5(c)', '5(c)(iii)', 'Section 7', '8(g)', '8(h)', '8(i)']);
  });

  it('leaves out the running head and foot, the contents line, stray marks, and what stands under an unnumbered heading', () => {
    const all = [...readClauses(PARA), ...readClauses(DECIMAL)].map((c) => c.text).join(' ');
    expect(all).not.toMatch(/Northwind Bank|Page \d of|Contents|\| |Form 9\.4|99 crore/);
    // a clause that runs onto the next line keeps it
    expect(readClauses(PARA).find((c) => c.clause === 'Para 6')!.text).toMatch(/from the acquisition price\.$/);
  });

  it('keeps the subject of a clause from the clauses it stands under', () => {
    const c = readClauses(DECIMAL).find((x) => x.clause === '7.1.1')!;
    expect(c.context).toMatch(/ELIGIBILITY/);
    expect(c.context).toMatch(/Credit rating/);
  });

  it('does not open a clause at a reference that only continues a sentence', () => {
    const pages = [page(1, ['2.1 The terms have the meaning given to them under', 'Section 2(1) of the Companies Act, 2013 and the rules.', '2.2 Nothing else applies here at all.'])];
    expect(refsOf(pages)).toEqual(['2.1', '2.2']);
    expect(readClauses(pages)[0].text).toMatch(/Section 2\(1\) of the Companies Act/);
  });
});

describe('thresholds in other wordings', () => {
  it('reads each threshold of a "Para" policy from its own clause', () => {
    const { got } = readPolicy(PARA);
    const v = (k: string) => [got(k)?.value, got(k)?.citation.locator];
    expect(v('pol.minRating')).toEqual(['A-', 'Para 4(a)']);
    expect(v('pol.minOutlook')).toEqual(['Stable', 'Para 4(a)']);
    expect(v('pol.minMcap')).toEqual([17500000000, 'Para 4(b)']);
    expect(v('pol.profitYears')).toEqual([4, 'Para 4(c)']);
    expect(v('pol.minFreeFloat')).toEqual([12, 'Para 4(d)']);
    expect(v('pol.maxBankHolding')).toEqual([0.75, 'Para 4(e)']);
    expect(v('pol.maxIndustryGroup')).toEqual([400000000, 'Para 5(a)']);
    // the issuer clause says "in a financial year": it is not the annual limit
    expect(v('pol.maxIssuer')).toEqual([200000000, 'Para 5(b)(i)']);
    expect(v('pol.annualLimit')).toEqual([2600000000, 'Para 5(b)(ii)']);
    expect(v('pol.cmeDirectPct')).toEqual([18, 'Para 5(b)(iii)']);
    expect(v('pol.cmeAggregatePct')).toEqual([35, 'Para 5(b)(iii)']);
    expect(v('pol.stopLossPct')).toEqual([7.5, 'Para 6']);
    expect(got('pol.version')?.value).toBe('6.4');
    expect(got('pol.effectiveDate')?.value).toBe('2026-04-01');
    // no clause on an IPO book: nothing is read for it
    expect(got('pol.ipoSubLimit')).toBeUndefined();
  });

  it('reads deep decimal clauses, "or more", "less than" and an age in days', () => {
    const { got } = readPolicy(DECIMAL);
    const v = (k: string) => [got(k)?.value, got(k)?.citation.locator];
    expect(v('pol.minRating')).toEqual(['BBB+', 'Clause 7.1.1']);
    expect(v('pol.minOutlook')).toEqual(['Positive', 'Clause 7.1.2']);
    expect(v('pol.minMcap')).toEqual([31500000000, 'Clause 7.2']);
    expect(v('pol.profitYears')).toEqual([2, 'Clause 7.3']);
    expect(v('pol.minFreeFloat')).toEqual([15, 'Clause 7.4']);
    expect(v('pol.maxBankHolding')).toEqual([1.6, 'Clause 9.1']);
    expect(v('pol.ipoSubLimit')).toEqual([6400000000, 'Clause 9.2']);
    expect(v('pol.exposureMaxAgeDays')).toEqual([21, 'Clause 9.5']);
  });

  it('reads "4(a)", "4 (b)", "(iii)" under a lettered item and a "Section" with their thresholds', () => {
    const { got } = readPolicy(COMPOUND);
    const v = (k: string) => [got(k)?.value, got(k)?.citation.locator];
    expect(v('pol.minRating')).toEqual(['BBB', 'Clause 4(a)']);
    expect(v('pol.minMcap')).toEqual([24000000000, 'Clause 4(b)']);
    expect(v('pol.maxIndustryGroup')).toEqual([450000000, 'Clause 5(c)(iii)']);
    expect(v('pol.stopLossPct')).toEqual([6, 'Section 7']);
  });
});

describe("a check of VeriIPO's own that the policy may not have", () => {
  it('records that the policy has no clause on the age of exposure data, when nothing in it is on that subject', () => {
    const { ctx } = readPolicy(PARA);
    const n = ctx.fieldNotes!.find((x) => x.keys.includes('pol.exposureMaxAgeDays'))!;
    expect(n.absent).toBe(true);
    expect(n.text).toMatch(/^Not in this policy: VeriIPO read 11 clauses on 2 pages and found none on the maximum age of exposure data\. If the policy has one, enter it with its clause and page$/);
  });

  it('does not, when a clause is on that subject but its limit cannot be read ("within a month")', () => {
    const { ctx, got } = readPolicy(COMPOUND);
    expect(got('pol.exposureMaxAgeDays')).toBeUndefined();
    expect((ctx.fieldNotes ?? []).some((x) => x.keys.includes('pol.exposureMaxAgeDays'))).toBe(false);
    expect(ctx.notes.join(' ')).toMatch(/not found in the document: .*Maximum age of exposure data/);
  });

  it('never for a check of the problem statement', () => {
    const { ctx } = readPolicy(PARA);
    expect((ctx.fieldNotes ?? []).filter((x) => x.absent).flatMap((x) => x.keys)).toEqual(['pol.exposureMaxAgeDays', 'pol.maxStatHolding', 'pol.singleBorrowerPct', 'pol.groupBorrowerPct', 'pol.defaulterCheck', 'pol.trackRecordYears', 'pol.noLitigation', 'pol.defaultYears', 'pol.noConflict', 'pol.listing', 'pol.entityEquityPct', 'pol.allEquityPct']);
  });
});

// ------------------------------------------------------------------------------------- the checks

let data: CaseData;
let r: CaseResult;
let polDoc: SourceDocument;
const [analyst, reviewer] = DEMO_USERS;

beforeAll(async () => {
  useNodePlatform();
  data = (await buildCaseData('data/cases/tonbo.case.json', () => {})).data;
  r = runCase(data);
  polDoc = data.docs.find((d) => d.docType === 'INVESTMENT_POLICY')!;
}, 10 * 60 * 1000);

afterAll(async () => {
  await terminateOcr();
});

/** The reference case with its policy read from other pages. */
function withPolicy(pages: ParsedPage[]): CaseData {
  const { ctx } = readPolicy(pages, polDoc);
  return {
    ...data,
    candidates: [...data.candidates.filter((c) => c.citation.docId !== polDoc.docId), ...(ctx.out as Candidate[])],
    fieldNotes: { ...data.fieldNotes, [polDoc.docId]: ctx.fieldNotes ?? [] },
  };
}
const rec = (res: CaseResult, id: string) => res.policy.records.find((x) => x.ruleId === id)!;

describe('policy checks on a policy we did not write', () => {
  it('shows "Clause not found" for a check whose threshold is in no clause, never a default number', () => {
    const res = runCase(withPolicy(PARA));
    const r12 = rec(res, 'R12');
    expect(r12.clause).toBe('Clause not found');
    expect(r12.clausePage).toBeNull();
    expect(r12.status).toBe('manual-review');
    expect(rec(res, 'R1').clause).toBe('Para 4(a)');
    expect(rec(res, 'R8').clause).toBe('Para 5(b)(i)');
  });

  it("sets aside VeriIPO's own check when the policy has no clause on it, and it does not block the conclusion", () => {
    const res = runCase(withPolicy(PARA));
    const r13 = rec(res, 'R13');
    expect([r13.status, r13.clause, r13.threshold]).toEqual(['not-applicable', 'Not in this policy', 'None in this policy']);
    expect(r13.finding).toMatch(/This check is VeriIPO's own, not one of the problem statement's, so it does not block the conclusion$/);
    expect(res.policy.summary.blockReasons.join(' ')).not.toMatch(/R13/);
    // the limit checks are not held on the age of the data, and say how old it is
    expect(rec(res, 'R8').reasons.join(' ')).toMatch(/the policy sets no limit on the age of exposure data/);
    expect(res.exceptions.some((e) => e.ruleId === 'R13')).toBe(false);
  });

  it('counts a breach of the total IPO limit the policy states in the conclusion', () => {
    const texts = [...PARA[0].lines.map((l) => l.text), '(z) The outstanding IPO book shall not exceed Rs. 150 crore at any point of time.'];
    const res = runCase(withPolicy([page(1, texts), PARA[1]]));
    const r12 = rec(res, 'R12');
    expect([r12.status, r12.mandatory]).toEqual(['fail', true]);
    expect(rec(runCase(withPolicy(PARA)), 'R12').mandatory).toBe(false);
  });

  it('keeps a check of the problem statement blocking when its threshold is not read', () => {
    const pages = [page(1, PARA[0].lines.map((l) => l.text).filter((t) => !/^\(b\) Size|^upper end/.test(t))), PARA[1]];
    const res = runCase(withPolicy(pages));
    expect([rec(res, 'R2').status, rec(res, 'R2').clause]).toEqual(['manual-review', 'Clause not found']);
    expect(res.policy.summary.conclusionBlocked).toBe(true);
    expect(res.policy.summary.blockReasons.join(' ')).toMatch(/R2/);
  });

  it('compares the bank holding as the clause words it: "shall not exceed" allows the limit, "less than" does not', () => {
    const r5 = rec(runCase(withPolicy(PARA)), 'R5');
    expect([r5.threshold, r5.comparison]).toEqual(['Not above 0.75% of post-issue capital', '<=']);
    const strict = rec(runCase(withPolicy(DECIMAL)), 'R5');
    expect([strict.threshold, strict.comparison]).toEqual(['Less than 1.60% of post-issue capital', '<']);
  });

  it('fails a Stable outlook where the policy asks for a Positive one', () => {
    const fields: Record<string, FieldRecord> = { ...r.fields, 'pol.minOutlook': { ...r.fields['pol.minOutlook'], value: 'Positive' } };
    const out = evaluatePolicy({ fields, metrics: r.metrics, periods: r.resolved.periods, params: r.params });
    const r1 = out.records.find((x) => x.ruleId === 'R1')!;
    expect(r.fields['rating.outlook'].value).toBe('Stable');
    expect([r1.status, r1.finding]).toEqual(['fail', 'Outlook Stable is below the Positive outlook clause 4.1 asks for']);
  });

  it('marks a pass that rests on a calculation from a low-confidence value as conditional', () => {
    const fields: Record<string, FieldRecord> = { ...r.fields, 'cap.postIssueShares': { ...r.fields['cap.postIssueShares'], status: 'low-confidence' } };
    const out = evaluatePolicy({ fields, metrics: r.metrics, periods: r.resolved.periods, params: r.params });
    expect(rec(r, 'R2').status).toBe('pass');
    expect(out.records.find((x) => x.ruleId === 'R2')!.status).toBe('conditional');
    expect(out.records.find((x) => x.ruleId === 'R4')!.status).toBe('conditional');
  });
});

describe('a threshold a person confirms or enters with its clause', () => {
  it('uses a threshold entered with its clause and page, and shows that reference', () => {
    const d = withPolicy(PARA);
    const ev = [...d.events];
    ev.push(makeEvent(ev, 'analyst-input', analyst, { at: '2026-10-14T12:00:00+05:30', target: { kind: 'field', id: 'pol.ipoSubLimit' }, after: 4300000000, reason: 'The IPO book limit is in Para 5(d), not read from the scan', source: 'Investment Policy, Para 5(d), page 2', payload: { unit: 'INR', clauseRef: { clause: 'Para 5(d)', page: 2, docId: polDoc.docId } } }));
    const r12 = rec(runCase(d, ev), 'R12');
    expect([r12.clause, r12.clausePage, r12.thresholdValue, r12.policyTextVerified]).toEqual(['Para 5(d)', 2, 4300000000, true]);
    expect(r12.status).not.toBe('manual-review');
    expect(r12.reasons.join(' ')).not.toMatch(/Threshold not available/);
  });

  it('settles a threshold read with low confidence once a person confirms it against its page', () => {
    const faint = PARA.map((p) => ({ ...p, ocrConfidence: 52 }));
    const d = withPolicy(faint);
    const before = runCase(d);
    expect(before.fields['pol.minMcap'].status).toBe('low-confidence');
    expect(rec(before, 'R2').reasons.join(' ')).toMatch(/Threshold read with low confidence: Minimum post-issue market capitalisation/);
    const ev = [...d.events];
    const read = before.fields['pol.minMcap'].primary!;
    ev.push(makeEvent(ev, 'conflict-resolved', reviewer, { at: '2026-10-14T12:00:00+05:30', target: { kind: 'field', id: 'pol.minMcap' }, after: read.value as number, reason: 'Checked against the page', payload: { candidateId: read.id, unit: 'INR', confirm: true } }));
    const after = runCase(d, ev);
    expect(after.fields['pol.minMcap'].status).toBe('reviewer-resolved');
    expect(rec(after, 'R2').reasons.join(' ')).not.toMatch(/low confidence: Minimum post-issue market capitalisation/);
    expect(rec(after, 'R2').clause).toBe('Para 4(b)');
  });
});

describe('exposure figures confirmed current on a date', () => {
  /** the reference case reviewed after listing, when its exposure summary is past the age the policy allows */
  function late(extra: (ev: ReviewEvent[]) => void = () => {}) {
    const ev = [...data.events];
    ev.push(makeEvent(ev, 'parameter-changed', analyst, { at: '2026-12-04T10:00:00+05:30', after: { appraisalDate: '2026-12-04', acquisitionPrice: 700 }, reason: 'Post-listing review' }));
    extra(ev);
    return runCase(data, ev);
  }

  it('counts the age from the date the figures were confirmed current, and lets the limit checks run', () => {
    const stale = late();
    expect(rec(stale, 'R13').status).toBe('fail');
    expect(rec(stale, 'R8').status).toBe('manual-review');
    const ok = late((ev) => ev.push(makeEvent(ev, 'exposure-confirmed', analyst, { at: '2026-12-04T11:00:00+05:30', target: { kind: 'case', id: data.caseId }, reason: 'Mid Office confirmed no IPO investment since the summary', payload: { asOf: '2026-09-30', currentOn: '2026-12-01' } })));
    const r13 = rec(ok, 'R13');
    expect(r13.status).toBe('pass');
    expect(r13.finding).toBe('Priya Sharma confirmed that the figures of the exposure summary as on 30 Sep 2026 are current on 1 Dec 2026, 3 days before the appraisal date');
    expect(rec(ok, 'R8').status).not.toBe('manual-review');
    expect(ok.state.exposureConfirmation?.reason).toBe('Mid Office confirmed no IPO investment since the summary');
  });

  it('does not apply to another summary, to a date after the appraisal, or without a reason; and can be withdrawn', () => {
    const other = late((ev) => ev.push(makeEvent(ev, 'exposure-confirmed', analyst, { at: '2026-12-04T11:00:00+05:30', target: { kind: 'case', id: data.caseId }, reason: 'Confirmed by Mid Office', payload: { asOf: '2026-08-31', currentOn: '2026-12-01' } })));
    expect(rec(other, 'R13').status).toBe('fail');
    expect(rec(other, 'R13').reasons.join(' ')).toMatch(/the summary in use is as on 30 Sep 2026, so the record does not apply/);
    const future = late((ev) => ev.push(makeEvent(ev, 'exposure-confirmed', analyst, { at: '2026-12-04T11:00:00+05:30', target: { kind: 'case', id: data.caseId }, reason: 'Confirmed by Mid Office', payload: { asOf: '2026-09-30', currentOn: '2026-12-09' } })));
    expect(rec(future, 'R13').status).toBe('fail');
    const bare = late((ev) => ev.push(makeEvent(ev, 'exposure-confirmed', analyst, { at: '2026-12-04T11:00:00+05:30', target: { kind: 'case', id: data.caseId }, reason: '', payload: { asOf: '2026-09-30', currentOn: '2026-12-01' } })));
    expect(bare.state.exposureConfirmation).toBeNull();
    const back = late((ev) => {
      ev.push(makeEvent(ev, 'exposure-confirmed', analyst, { at: '2026-12-04T11:00:00+05:30', target: { kind: 'case', id: data.caseId }, reason: 'Confirmed by Mid Office', payload: { asOf: '2026-09-30', currentOn: '2026-12-01' } }));
      ev.push(makeEvent(ev, 'exposure-confirmed', reviewer, { at: '2026-12-04T12:00:00+05:30', target: { kind: 'case', id: data.caseId }, reason: 'Mid Office withdrew the confirmation', payload: { withdraw: true } }));
    });
    expect(rec(back, 'R13').status).toBe('fail');
  });

  it('leaves every live re-test in the working agreeing with the checks', async () => {
    const ok = late((ev) => ev.push(makeEvent(ev, 'exposure-confirmed', analyst, { at: '2026-12-04T11:00:00+05:30', target: { kind: 'case', id: data.caseId }, reason: 'Mid Office confirmed no IPO investment since the summary', payload: { asOf: '2026-09-30', currentOn: '2026-12-01' } })));
    const [f] = await generateOutputs(ok, analyst, '2026-12-04T18:00:00+05:30', ['ipo-working']);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(f.bytes as unknown as ArrayBuffer);
    const ev = new Evaluator(wb);
    const pol = wb.getWorksheet('Policy')!;
    let live = 0;
    for (let row = 5; row <= pol.rowCount; row++) {
      const v: any = pol.getCell(row, 11).value;
      if (v && typeof v === 'object' && 'formula' in v) {
        live++;
        expect(ev.cell('Policy', `K${row}`), `Policy row ${row} (${pol.getCell(row, 1).value})`).toBe('yes');
      }
    }
    expect(live).toBeGreaterThan(5);
  });
});

// ------------------------------------------------------------------- found by the independent review

const onePage = (texts: string[], confidence = 91) => readPolicy([page(1, texts, confidence)]);
const valuesOf = (ctx: ReturnType<typeof readPolicy>['ctx'], key: string) => ctx.out.filter((c) => c.fieldKey === key).map((c) => [c.value, c.citation.locator]);

describe('a limit is read only from a clause on its subject', () => {
  it('leaves a definition out: the rating it names is not the eligibility rating', () => {
    const { ctx } = onePage(['3. DEFINITIONS', '3.2 "Investment grade" means a long-term rating of BBB- or above with a Stable or Developing outlook.', '4. ELIGIBILITY', '4.1 Credit rating: The issuer shall be rated not below A- with a Positive outlook.']);
    expect(valuesOf(ctx, 'pol.minRating')).toEqual([['A-', 'Clause 4.1']]);
    expect(valuesOf(ctx, 'pol.minOutlook')).toEqual([['Positive', 'Clause 4.1']]);
  });

  it('reads the market capitalisation, not the issue size stated before it in the same clause', () => {
    const { ctx } = onePage(['4. ELIGIBILITY', '4.2 Size: A minimum issue size of Rs. 270 crore, and a post-issue market capitalisation of at least Rs. 2,380 crore.']);
    expect(valuesOf(ctx, 'pol.minMcap')).toEqual([[23800000000, 'Clause 4.2']]);
  });

  it('does not read an item for the subject of its lead-in when the item names another limit', () => {
    const { ctx } = onePage(['Para 5 Limits', '(b) Single issuer and annual limits:', '(i) The total IPO investment in a financial year shall not exceed Rs. 290 crore.', '(ii) The investment in any one issuer shall not exceed Rs. 35 crore.']);
    expect(valuesOf(ctx, 'pol.maxIssuer')).toEqual([[350000000, 'Para 5(b)(ii)']]);
    expect(valuesOf(ctx, 'pol.annualLimit')).toEqual([[2900000000, 'Para 5(b)(i)']]);
  });

  it("takes the bank's holding limit, not a pledge limit or a figure in a condition", () => {
    const { ctx } = onePage(['4. ELIGIBILITY', '4.4 Promoter holding: Pledged shares shall not exceed 27% of the promoter holding.', '4.6 Holding limit: Where the holding of the Bank is below 6% no Board report is needed; the holding shall not exceed 0.9% of the post-issue capital.']);
    expect(valuesOf(ctx, 'pol.maxBankHolding')).toEqual([[0.9, 'Clause 4.6']]);
    expect(ctx.out.find((c) => c.fieldKey === 'pol.maxBankHolding')!.notes).toContain('not above');
  });

  it('reads a holding clause that names the trading book, and an annual limit that names the records', () => {
    const { ctx } = onePage(['4.6 Holding: The holding of the Bank in the issuer, in the trading book or otherwise, shall be less than 0.85% of the post-issue capital.', '5.3 Annual limit: IPO investments in a financial year, as per the records of Treasury, shall not exceed Rs. 330 crore.']);
    expect(valuesOf(ctx, 'pol.maxBankHolding')).toEqual([[0.85, 'Clause 4.6']]);
    expect(valuesOf(ctx, 'pol.annualLimit')).toEqual([[3300000000, 'Clause 5.3']]);
  });

  it('keeps both values when a clause states two for one limit, for a person to pick', () => {
    const { ctx } = onePage(['6.1 Stop-loss: Exit if the price falls by 11% in a single day, and in any case at 16% below the acquisition price.']);
    expect(valuesOf(ctx, 'pol.stopLossPct')).toEqual([
      [11, 'Clause 6.1'],
      [16, 'Clause 6.1'],
    ]);
    expect(ctx.out.find((c) => c.fieldKey === 'pol.stopLossPct')!.notes!.join(' ')).toMatch(/The policy states 2 different values for this: 11 in Clause 6\.1; 16 in Clause 6\.1\. A person picks the one that applies/);
  });

  it('reads "(i)" after "(h) Limits:" as the first item under (h)', () => {
    const pages = [page(1, ['8. OTHER MATTERS', '(g) Records shall be kept for nine years.', '(h) Limits:', '(i) Direct capital market exposure shall not exceed 17% of net worth.', '(ii) Aggregate capital market exposure shall not exceed 33% of net worth.'])];
    expect(refsOf(pages)).toEqual(['8(g)', '8(h)(i)', '8(h)(ii)']);
    const { ctx } = readPolicy(pages);
    expect(valuesOf(ctx, 'pol.cmeDirectPct')).toEqual([[17, 'Clause 8(h)(i)']]);
    expect(valuesOf(ctx, 'pol.cmeAggregatePct')).toEqual([[33, 'Clause 8(h)(ii)']]);
  });

  it('keeps an amount wrapped onto the last line of two pages, and a percentage on a line of its own', () => {
    const pages = [
      page(1, ['4. ELIGIBILITY', '4.6 Holding: The holding of the Bank shall be less than', '0.8%.']),
      page(2, ['5. LIMITS', '5.1 Industry and group concentration: The IPO investment in any one industry or group shall not exceed', 'Rs. 65 crore.']),
      page(3, ['5.2 Single issuer: The investment in a single IPO shall not exceed', 'Rs. 45 crore.']),
    ];
    const { ctx } = readPolicy(pages);
    expect(valuesOf(ctx, 'pol.maxBankHolding')).toEqual([[0.8, 'Clause 4.6']]);
    expect(valuesOf(ctx, 'pol.maxIndustryGroup')).toEqual([[650000000, 'Clause 5.1']]);
    expect(valuesOf(ctx, 'pol.maxIssuer')).toEqual([[450000000, 'Clause 5.2']]);
  });
});

describe('the age of the exposure data', () => {
  it('is not a deadline in days ("made within 80 days of approval")', () => {
    const { ctx } = onePage(['5. EXPOSURE LIMITS', '5.2 Single issuer: The investment in a single IPO shall not exceed Rs. 35 crore; it shall be made within 80 days of IC approval.', '5.7 Utilisation shall be computed on the exposure summary, which shall not be older than 38 days.']);
    expect(valuesOf(ctx, 'pol.exposureMaxAgeDays')).toEqual([[38, 'Clause 5.7']]);
  });

  it('reads "not more than a week old" as 7 days', () => {
    const { ctx } = onePage(['5. EXPOSURE LIMITS', '5.7 Limits shall be tested on Mid Office position data not more than a week old.']);
    expect(valuesOf(ctx, 'pol.exposureMaxAgeDays')).toEqual([[7, 'Clause 5.7']]);
  });

  it('is not said to be absent when a clause bears on it but sets no number of days', () => {
    for (const w of ['Limit utilisation shall be computed on the latest fortnightly exposure report.', 'Limits shall be tested on the exposure summary as at the end of the preceding month.']) {
      const { ctx } = onePage(['5. EXPOSURE LIMITS', '5.1 Single issuer: The investment in a single IPO shall not exceed Rs. 35 crore.', `5.7 ${w}`]);
      expect(ctx.out.some((c) => c.fieldKey === 'pol.exposureMaxAgeDays'), w).toBe(false);
      expect((ctx.fieldNotes ?? []).some((n) => n.keys.includes('pol.exposureMaxAgeDays')), w).toBe(false);
      expect(ctx.notes.join(' '), w).toMatch(/not found in the document: .*Maximum age of exposure data/);
    }
  });

  it('is not said to be absent when a page of the policy was not read well', () => {
    const { ctx } = readPolicy([PARA[0], { ...PARA[1], ocrConfidence: 60 }]);
    expect((ctx.fieldNotes ?? []).some((n) => n.keys.includes('pol.exposureMaxAgeDays'))).toBe(false);
    expect(ctx.notes.join(' ')).toMatch(/No clause on the maximum age of exposure data was found, but page 2 of the policy was not read well enough to say the policy has none/);
  });

  it('can be recorded as not in this policy by a person, with the pages checked; and the record withdrawn', () => {
    const d = withPolicy(COMPOUND);
    expect(rec(runCase(d), 'R13').status).toBe('manual-review');
    const ev = [...d.events];
    ev.push(makeEvent(ev, 'field-not-disclosed', analyst, { at: '2026-10-14T12:00:00+05:30', target: { kind: 'field', id: 'pol.exposureMaxAgeDays' }, reason: 'Read every limits clause; none sets an age for the data', payload: { pages: '1' } }));
    const after = runCase(d, ev);
    const r13 = rec(after, 'R13');
    expect([r13.status, r13.clause]).toEqual(['not-applicable', 'Not in this policy']);
    expect(r13.finding).toMatch(/^Not in this policy: recorded by Priya Sharma on 14 Oct 2026 \(pages checked: 1; "Read every limits clause; none sets an age for the data"\)\. This check is VeriIPO's own/);
    expect(after.policy.summary.blockReasons.join(' ')).not.toMatch(/R13/);
    ev.push(makeEvent(ev, 'field-not-disclosed', reviewer, { at: '2026-10-14T13:00:00+05:30', target: { kind: 'field', id: 'pol.exposureMaxAgeDays' }, reason: 'Clause 8(i) is on the age of the data', payload: { withdraw: true } }));
    expect(rec(runCase(d, ev), 'R13').status).toBe('manual-review');
  });
});

describe('a threshold typed without its clause, and two values in the policy', () => {
  it('does not settle a check with a threshold corrected without its clause', () => {
    const corrected = (clauseRef?: object) => {
      const ev = [...data.events];
      ev.push(makeEvent(ev, 'field-corrected', reviewer, { at: '2026-10-14T12:00:00+05:30', target: { kind: 'field', id: 'pol.minMcap' }, after: 21500000000, reason: 'Typed from the scan', source: 'policy', payload: { unit: 'INR', ...(clauseRef ? { clauseRef } : {}) } }));
      return rec(runCase(data, ev), 'R2');
    };
    const bare = corrected();
    expect([bare.status, bare.policyTextVerified]).toEqual(['manual-review', false]);
    expect(bare.reasons.join(' ')).toMatch(/Minimum post-issue market capitalisation was entered by Rahul Verma without the clause it comes from: enter it on the Policy screen with its clause and page/);
    const sourced = corrected({ clause: '4.2', page: 3, docId: polDoc.docId });
    expect(sourced.status).not.toBe('manual-review');
    expect(sourced.policyTextVerified).toBe(true);
  });

  it('sends a check to a person when two clauses state different values, even from pages read with different confidence', () => {
    const two = [page(1, PARA[0].lines.map((l) => l.text), 99), page(2, [...PARA[1].lines.map((l) => l.text), 'Para 7 Size: the post-issue market capitalisation shall in every case be at least Rs. 1,950 crore.'], 80)];
    const d = withPolicy(two);
    const res = runCase(d);
    const f = res.fields['pol.minMcap'];
    expect(f.status).toBe('conflict');
    expect(f.setAside ?? []).toEqual([]);
    const r2 = rec(res, 'R2');
    expect([r2.status, r2.threshold]).toEqual(['manual-review', 'More than one value in the policy']);
    expect(r2.reasons.join(' ')).toMatch(/The policy states more than one value for Minimum post-issue market capitalisation: ₹1,750\.00 cr in Para 4\(b\); ₹1,950\.00 cr in Para 7\. Pick the one that applies on the Policy screen/);
    const pick = f.candidates.find((c) => c.citation.locator === 'Para 7')!;
    const ev = [...d.events];
    ev.push(makeEvent(ev, 'conflict-resolved', reviewer, { at: '2026-10-14T12:00:00+05:30', target: { kind: 'field', id: 'pol.minMcap' }, after: pick.value as number, reason: 'Para 7 applies in every case', payload: { candidateId: pick.id, unit: 'INR', confirm: true } }));
    const after = rec(runCase(d, ev), 'R2');
    expect([after.clause, after.thresholdValue]).toEqual(['Para 7', 19500000000]);
    expect(after.status).not.toBe('manual-review');
  });

  it('compares a holding limit a person entered as the wording they chose for its clause', () => {
    const typed = (wording?: string) => {
      const d = withPolicy(PARA);
      const ev = [...d.events];
      ev.push(makeEvent(ev, 'field-corrected', reviewer, { at: '2026-10-14T12:00:00+05:30', target: { kind: 'field', id: 'pol.maxBankHolding' }, after: 0.75, reason: 'Checked on the page', source: 'Investment Policy, Para 4(e), page 1', payload: { unit: 'PCT', clauseRef: { clause: 'Para 4(e)', page: 1, docId: polDoc.docId, ...(wording ? { wording } : {}) } } }));
      return rec(runCase(d, ev), 'R5');
    };
    expect(typed('less than').comparison).toBe('<');
    expect(typed('not above').comparison).toBe('<=');
    const unsaid = typed();
    expect(unsaid.comparison).toBe('<');
    expect(unsaid.reasons.join(' ')).toMatch(/The clause's wording \(less than, or not above\) is not known; the problem statement's "below 1%" applies/);
  });
});

// ------------------------------------------------------------------- found by the second review

describe('whose figure it is, when a clause names more than one subject', () => {
  it('gives a figure to the subject named after it when no other is named between', () => {
    const a = onePage(['5. LIMITS', '5.2 The IPO investment shall not exceed Rs. 315 crore in a financial year and shall not exceed Rs. 23 crore per issuer.']).ctx;
    expect(valuesOf(a, 'pol.annualLimit')).toEqual([[3150000000, 'Clause 5.2']]);
    expect(valuesOf(a, 'pol.maxIssuer')).toEqual([[230000000, 'Clause 5.2']]);
    const b = onePage(['5. LIMITS', '5.2 The aggregate IPO investment in a financial year shall not exceed Rs. 315 crore, with not more than Rs. 23 crore in any one issuer.']).ctx;
    expect(valuesOf(b, 'pol.annualLimit')).toEqual([[3150000000, 'Clause 5.2']]);
    expect(valuesOf(b, 'pol.maxIssuer')).toEqual([[230000000, 'Clause 5.2']]);
  });

  it("does not read a minimum public holding as the bank's maximum holding", () => {
    const { ctx } = onePage(['4. ELIGIBILITY', '4.4 Public holding: The public holding after the issue shall not be less than 13% of the post-issue capital.', '4.6 Holding: The Bank shall not hold more than 0.7% of the post-issue capital of an issuer.']);
    expect(valuesOf(ctx, 'pol.minFreeFloat')).toEqual([[13, 'Clause 4.4']]);
    expect(valuesOf(ctx, 'pol.maxBankHolding')).toEqual([[0.7, 'Clause 4.6']]);
  });

  it('keeps a limit whose clause also names promoters, explains itself with "which means", or calls the public\'s holding a stake', () => {
    expect(valuesOf(onePage(['4.6 Holding: The holding of the Bank in the issuer shall be less than 0.65% of the post-issue capital, and the Bank shall not invest where promoters have pledged more than 45% of their shares.']).ctx, 'pol.maxBankHolding')).toEqual([[0.65, 'Clause 4.6']]);
    expect(valuesOf(onePage(['4.6 Holding: The holding of the Bank shall be less than 0.65% of the post-issue capital, which means shares allotted plus shares already held.']).ctx, 'pol.maxBankHolding')).toEqual([[0.65, 'Clause 4.6']]);
    expect(valuesOf(onePage(['4.4 Free float: The public shareholding, being the stake held by the public, shall be at least 14% of the post-issue capital.']).ctx, 'pol.minFreeFloat')).toEqual([[14, 'Clause 4.4']]);
  });

  it('does not split a clause at "Rs." inside an amount', () => {
    const { ctx } = onePage(['4. ELIGIBILITY', '4.2 The post-issue market capitalisation shall be not less than Rs. Two thousand one hundred crore (Rs. 2,100 crore).']);
    expect(valuesOf(ctx, 'pol.minMcap')).toEqual([[21000000000, 'Clause 4.2']]);
  });

  it('reads "shall not hold more than", "rated ... or higher" and "Minimum A-"', () => {
    expect(valuesOf(onePage(['4.6 The Bank shall not hold more than 0.7% of the post-issue capital of an issuer.']).ctx, 'pol.maxBankHolding')).toEqual([[0.7, 'Clause 4.6']]);
    expect(valuesOf(onePage(['4.1 The issuer shall be rated A or higher.']).ctx, 'pol.minRating')).toEqual([['A', 'Clause 4.1']]);
    expect(valuesOf(onePage(['4.1 Rating: Minimum A- (any SEBI-registered agency).']).ctx, 'pol.minRating')).toEqual([['A-', 'Clause 4.1']]);
  });

  it('reads "(i)" after a lead-in as a letter when "(j)" follows it, and "(v)" after "(u) Limits:" too', () => {
    expect(refsOf([page(1, ['8. OTHER MATTERS', '(h) The following shall be reported to the Board:', '(i) Any breach of an exposure limit, with the reasons.', '(j) Direct capital market exposure shall not exceed 17% of net worth.'])])).toEqual(['8(h)', '8(i)', '8(j)']);
    expect(refsOf([page(1, ['9. OTHER MATTERS', '(u) Limits:', '(v) Direct capital market exposure shall not exceed 17% of net worth.', '(w) Aggregate capital market exposure shall not exceed 33% of net worth.'])])).toEqual(['9(v)', '9(w)']);
  });
});

describe('the age of the exposure data, in other words', () => {
  it('is read when the clause names the data otherwise ("the MIS", "the books as on a date")', () => {
    for (const w of ['Headroom under each limit shall be computed on the MIS of Treasury, which shall not be older than 17 days.', 'Limits shall be checked against the books of the Bank as on a date not earlier than 17 days before the proposal.']) {
      const { ctx } = onePage(['5. EXPOSURE LIMITS', '5.1 Single issuer: The investment in a single IPO shall not exceed Rs. 23 crore.', `5.7 ${w}`]);
      expect(valuesOf(ctx, 'pol.exposureMaxAgeDays'), w).toEqual([[17, 'Clause 5.7']]);
    }
  });

  it('is never said to be absent when the policy has words on how recent data must be', () => {
    for (const w of ['Headroom shall be computed on the latest MIS of Treasury.', 'Headroom shall be computed on the books of the Bank as on a date close to the proposal, updated weekly.']) {
      const { ctx } = onePage(['5. EXPOSURE LIMITS', '5.1 Single issuer: The investment in a single IPO shall not exceed Rs. 23 crore.', `5.7 ${w}`]);
      expect((ctx.fieldNotes ?? []).some((n) => n.keys.includes('pol.exposureMaxAgeDays')), w).toBe(false);
    }
  });

  it('is not a deadline for a report ("within 6 days of the end of each month", "within the last 6 days of each quarter")', () => {
    for (const w of ['The exposure report shall be prepared within 6 days of the end of each month.', 'Exposure statements shall be placed before the ALCO within the last 6 days of each quarter.']) {
      const { ctx } = onePage(['5. EXPOSURE LIMITS', `5.7 ${w}`]);
      expect(valuesOf(ctx, 'pol.exposureMaxAgeDays'), w).toEqual([]);
    }
  });

  it('is not recorded as not in this policy by an event without a reason', () => {
    const d = withPolicy(COMPOUND);
    const ev = [...d.events];
    ev.push(makeEvent(ev, 'field-not-disclosed', analyst, { at: '2026-10-14T12:00:00+05:30', target: { kind: 'field', id: 'pol.exposureMaxAgeDays' }, reason: '', payload: { pages: '1' } }));
    expect(rec(runCase(d, ev), 'R13').status).toBe('manual-review');
  });
});

describe('two places in an offer document', () => {
  it('still sets aside a weak reading from a chapter that was not found, as before (only policy clauses are two statements)', () => {
    const doc = { docId: 'rhp', docType: 'RHP', fileName: 'rhp.pdf', pageCount: 400, approvalStatus: 'approved' } as unknown as SourceDocument;
    const cand = (id: string, value: number, locator: string, extra: Partial<Candidate> = {}) =>
      ({ id, fieldKey: 'issue.faceValue', value, unit: 'INR_PER_SHARE', rawText: String(value), citation: { docId: 'rhp', fileName: 'rhp.pdf', docType: 'RHP', page: 10, section: null, excerpt: `Face value ${value}`, bbox: null, locator }, confidence: 0.97, method: 'text', hierarchyRank: 1, ...extra }) as unknown as Candidate;
    const out = resolveFields({ docs: [doc], candidates: [cand('a', 10, 'The Offer: summary'), cand('b', 5, 'Capital structure', { chapterNotFound: 'Capital Structure' } as Partial<Candidate>)], params: { appraisalDate: '2026-10-14', proposedAmountInr: null } } as never);
    const f = out.fields['issue.faceValue'];
    expect(f.status).not.toBe('conflict');
    expect((f.setAside ?? []).map((s) => s.reason)).toEqual(['chapter-not-found']);
  });
});

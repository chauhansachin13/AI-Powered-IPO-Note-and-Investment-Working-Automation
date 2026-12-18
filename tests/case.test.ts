// End-to-end tests on the Tonbo Imaging reference case: the real offer documents, exchange
// filings and newspaper advertisements, with the synthetic policy and exposure files.
//
// They check the targets of the problem statement against a hand-checked gold set
// (data/gold/tonbo.json): extraction accuracy, exact calculations, traceability to a source page,
// policy outcomes, and the rules that keep the tool honest (no silent choices, no auto-applied
// conflicts, set-aside data, guards, approvals that go out of date, masking). The outputs are
// opened and their live Excel formulas recomputed.
//
// The first run parses and OCRs every document (a few minutes); later runs read the parse cache.

import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { terminateOcr, useNodePlatform } from '../src/cli/nodePlatform';
import { buildCaseData, type BuiltCase } from '../src/cli/buildCase';
import { runCase, type CaseData, type CaseResult } from '../src/engine/pipeline';
import { DEMO_USERS, makeEvent, makerCheckerConflict } from '../src/engine/review/events';
import { generateOutputs, type OutputFile } from '../src/engine/output';
import { buildNoteDoc } from '../src/engine/output/noteModel';
import { AccessIndex, maskEvent, maskNote } from '../src/engine/security/access';
import { eventsCsv, verifyChain, verifyStoredChain } from '../src/engine/output/audit';
import type { Candidate, ReviewEvent } from '../src/engine/types';
import { Evaluator } from './helpers/xlformula';

const [analyst, reviewer, approver, auditor, viewer] = DEMO_USERS;
const SYSTEM = { id: 'system', name: 'Scenario', role: 'system' as const };

interface GoldField {
  id: string;
  value: number | string;
  file: string;
  page?: number;
  evidence: string;
  alsoIn?: string[];
  ocrMisread?: { file: string; page: number; read: number; printed: number };
}
interface Gold {
  fields: GoldField[];
  calculations: { id: string; expr: string }[];
  policy: Record<string, Record<string, string>>;
}

const gold: Gold = JSON.parse(fs.readFileSync('data/gold/tonbo.json', 'utf8'));
const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(1e-9, Math.abs(b) * 1e-9);

let built: BuiltCase;
let data: CaseData;
let pre: CaseResult;
let post: CaseResult;

/** Events for a scenario: the reference events plus the scenario's parameter change. */
function scenarioEvents(id: string, base: ReviewEvent[] = data.events): ReviewEvent[] {
  const sc = data.scenarios!.find((s) => s.id === id)!;
  const ev = [...base];
  if (sc.appraisalDate !== data.baseParams.appraisalDate || sc.acquisitionPrice)
    ev.push(makeEvent(ev, 'parameter-changed', SYSTEM, { at: '2026-12-04T23:59:00+05:30', after: { appraisalDate: sc.appraisalDate, ...(sc.acquisitionPrice ? { acquisitionPrice: sc.acquisitionPrice } : {}) }, reason: sc.label }));
  return ev;
}

function pageText(fileName: string, page?: number): string {
  const doc = built.data.docs.find((d) => d.fileName === fileName);
  if (!doc) throw new Error(`No document ${fileName}`);
  const p = built.parsed[doc.docId];
  if (page) return p.pages.find((x) => x.pageNo === page)?.text ?? '';
  return p.pages.map((x) => x.text).join('\n') + JSON.stringify(p.structured ?? '');
}

const docName = (r: CaseResult, docId: string) => r.docs.find((d) => d.docId === docId)?.fileName;

beforeAll(async () => {
  useNodePlatform();
  built = await buildCaseData('data/cases/tonbo.case.json', () => {});
  data = built.data;
  pre = runCase(data);
  post = runCase(data, scenarioEvents('post-listing'));
}, 900_000);

afterAll(async () => {
  await terminateOcr();
});

describe('gold set: extraction accuracy and traceability', () => {
  it('every gold value is stated on the page the gold set names (the gold set itself is checked)', () => {
    const missing = gold.fields.filter((g) => !norm(pageText(g.file, g.page)).includes(norm(g.evidence))).map((g) => `${g.id}: "${g.evidence}" not on ${g.file} p.${g.page}`);
    expect(missing).toEqual([]);
  });

  it('reads at least 95% of the gold values correctly (target: extraction accuracy of 95% or more)', () => {
    const misses: string[] = [];
    for (const g of gold.fields) {
      const f = pre.fields[g.id];
      const v = f?.value;
      const ok = typeof g.value === 'number' ? typeof v === 'number' && close(v, g.value) : Array.isArray(v) ? v.includes(g.value) : String(v) === g.value;
      if (!ok) misses.push(`${g.id}: read ${JSON.stringify(v)} (${f?.status}), gold ${JSON.stringify(g.value)}`);
    }
    const accuracy = 1 - misses.length / gold.fields.length;
    expect(gold.fields.length).toBeGreaterThanOrEqual(100);
    expect(accuracy, misses.join('\n')).toBeGreaterThanOrEqual(0.95);
  });

  it('cites the source the hierarchy should use for each gold value', () => {
    const wrong: string[] = [];
    for (const g of gold.fields) {
      const p = pre.fields[g.id]?.primary;
      if (!p) continue;
      const at = `${docName(pre, p.citation.docId)}${p.citation.page ? ` p.${p.citation.page}` : ''}`;
      const want = `${g.file}${g.page ? ` p.${g.page}` : ''}`;
      if (at !== want && !(g.alsoIn ?? []).includes(at)) wrong.push(`${g.id}: cites ${at}, gold ${want}`);
    }
    expect(wrong).toEqual([]);
  });

  it('traces every value in use to a page of an ingested document, and text readings to text on that page', () => {
    const used = Object.values(pre.fields).filter((f) => f.primary && !f.override && f.value !== null);
    expect(used.length).toBeGreaterThan(250);
    const broken: string[] = [];
    for (const f of used) {
      const c = f.primary!;
      const doc = pre.docs.find((d) => d.docId === c.citation.docId);
      if (!doc) {
        broken.push(`${f.id}: cites an unknown document`);
        continue;
      }
      if (doc.mediaType !== 'application/pdf') continue; // spreadsheets and snapshots cite a sheet or field path
      if (!c.citation.page || c.citation.page < 1 || c.citation.page > doc.pageCount) {
        broken.push(`${f.id}: page ${c.citation.page} outside ${doc.fileName}`);
        continue;
      }
      // list and table fields summarise several rows ("13 selling shareholders"); their excerpt holds the rows
      if (c.method === 'pattern' && f.unit !== 'LIST' && f.unit !== 'TABLE' && !norm(built.parsed[doc.docId].pages[c.citation.page - 1].text).includes(norm(c.rawText))) broken.push(`${f.id}: "${c.rawText.slice(0, 60)}" not on ${doc.fileName} p.${c.citation.page}`);
    }
    expect(broken).toEqual([]);
    expect(pre.stats.traceabilityPct).toBe(100);
  });

  it('reports mandatory coverage and section completeness above the targets', () => {
    expect(pre.stats.mandatoryCoveragePct).toBeGreaterThanOrEqual(95);
    expect(pre.stats.sectionsPopulatedPct).toBeGreaterThanOrEqual(90);
    expect(pre.stats.crossChecksPassed).toBe(pre.stats.crossChecksRun);
    expect(pre.stats.reportedWithin).toBe(pre.stats.reportedChecked);
  });

  it('flags missing fields without inventing a value', () => {
    const missing = Object.values(pre.fields).filter((f) => f.status === 'missing');
    expect(missing.length).toBeGreaterThan(0);
    for (const f of missing) expect(f.value, f.id).toBeNull();
    // every missing critical field, and the latest period of a non-critical one, is an exception;
    // optional fields and older periods only count in the coverage figures
    const flagged = missing.filter((f) => f.mandatory === 'critical' || (f.mandatory === 'non-critical' && (!f.period || f.period === 'FY2026')));
    expect(flagged.map((f) => f.id)).toContain('cap.promoterPostPct');
    for (const f of flagged) expect(pre.exceptions.some((e) => e.id === `missing:${f.id}`), f.id).toBe(true);
  });

  it('reads net asset value per share for every year of the accounting ratios table', () => {
    const nav = (p: string) => pre.fields[`val.navPerShare@${p}`];
    expect([nav('FY2024').value, nav('FY2025').value, nav('FY2026').value]).toEqual([45.77, 85.57, 96.57]);
    const c = nav('FY2024').primary!.citation;
    expect(c.locator).toBe('Other Financial Information: accounting ratios');
    expect(pageText(c.fileName, c.page!)).toContain('45.77');
    // the latest year is printed in the basis for offer price section as well: two pages agree
    expect(nav('FY2026').status).toBe('validated');
  });

  it('reads total borrowings before the offer from the capitalisation statement and recalculates them', () => {
    const f = pre.fields['fin.totalBorrowings@3M2026-06'];
    expect(f.value).toBe(1_297_160_000);
    const c = f.primary!.citation;
    expect(c.locator).toBe('Capitalisation statement');
    expect(pageText(c.fileName, c.page!)).toContain('1,297.16');
    // the as-adjusted column and the ratio rows are not read; the balance sheet gives the same total
    expect(pre.metrics['totalDebt@3M2026-06'].value).toBe(1_297_160_000);
    expect(pre.exceptions.some((e) => e.id === 'recalc:totalDebt@3M2026-06')).toBe(false);
  });

  it('reads the Kannada edition of the price band advertisement with Kannada and English OCR', () => {
    const ad = data.docs.find((d) => /Vishwavani/.test(d.fileName))!;
    expect(ad.ocrPages).toHaveLength(6);
    const read = data.candidates.filter((c) => c.citation.docId === ad.docId);
    expect(Object.fromEntries(read.map((c) => [c.fieldKey, c.value]))).toMatchObject({
      'issue.priceBandLow': 665, 'issue.priceBandHigh': 700, 'issue.lotSize': 21, 'val.peAtCap': 78.83, 'val.peAtFloor': 74.89, 'issue.openDate': '2026-10-15',
    });
    // the edition adds an agreeing source to each value it prints, never a conflict
    for (const c of read) expect(pre.fields[c.period ? `${c.fieldKey}@${c.period}` : c.fieldKey]?.status, c.fieldKey).toBe('validated');
  });

  it("quotes the reader's note when a field it saw a reading for is left unfilled", () => {
    const rhp = data.docs.find((d) => d.docType === 'RHP')!;
    expect(pre.exceptions.find((e) => e.id === 'missing:risk.litigation')!.detail).toMatch(/^Not found in any ingested source/);
    const text = 'Litigation summary table: the rows do not add up to the total; not used';
    const r = runCase({ ...data, fieldNotes: { ...data.fieldNotes, [rhp.docId]: [...(data.fieldNotes?.[rhp.docId] ?? []), { keys: ['risk.litigation'], text }] } });
    expect(r.exceptions.find((e) => e.id === 'missing:risk.litigation')!.detail).toBe(
      `A reading was seen but not used. ${rhp.fileName}: ${text}. Check the page, then enter an analyst value with its source.`,
    );
  });
});

describe('calculations', () => {
  it('match the independent arithmetic in the gold set exactly (target: 100% numerical accuracy)', () => {
    const wrong: string[] = [];
    for (const c of gold.calculations) {
      const want = Function(`return (${c.expr})`)() as number;
      const m = pre.metrics[c.id];
      if (!m || m.value === null || !close(m.value, want)) wrong.push(`${c.id}: engine ${m?.value} (${m?.status}), expected ${want}`);
    }
    expect(wrong).toEqual([]);
  });

  it('refuses ratios with a negative base and growth across periods of different length', () => {
    const cc = pre.metrics['cashConversion@3M2026-06'];
    expect(cc.status).toBe('negative-denominator');
    expect(cc.value).toBeNull();
    const g = pre.metrics['revenueGrowth@3M2026-06'];
    expect(g.status).toBe('non-comparable-period');
    expect(g.value).toBeNull();
    expect(pre.metrics['revenueGrowth@FY2024'].status).toBe('missing-input');
    for (const id of ['cashConversion@3M2026-06', 'revenueGrowth@3M2026-06', 'revenueGrowth@FY2024']) {
      expect(pre.exceptions.find((e) => e.id === `calc:${id}`)?.type).toBe('unsupported-calculation');
    }
  });

  it('agree with the figures the issuer reports, within the disclosed rounding', () => {
    expect(pre.stats.reportedChecked).toBeGreaterThanOrEqual(40);
    expect(pre.stats.reportedWithin).toBe(pre.stats.reportedChecked);
  });

  it('are deterministic: the same inputs and events give the same result', () => {
    const again = runCase(data);
    expect(JSON.stringify(again.metrics)).toBe(JSON.stringify(pre.metrics));
    expect(JSON.stringify(again.policy)).toBe(JSON.stringify(pre.policy));
  });
});

describe('policy checks', () => {
  it('give the expected status for every rule in both scenarios', () => {
    for (const [id, r] of [['pre-bid', pre], ['post-listing', post]] as const) {
      const got = Object.fromEntries(r.policy.records.map((p) => [p.ruleId, p.status]));
      expect(got, id).toEqual(gold.policy[id]);
    }
  });

  it('read each threshold and clause from the ingested policy', () => {
    const doc = pre.docs.find((d) => d.docType === 'INVESTMENT_POLICY')!;
    for (const r of pre.policy.records) {
      expect(r.policyTextVerified, r.ruleId).toBe(true);
      expect(r.clauseText && norm(built.parsed[doc.docId].pages[r.clausePage! - 1].text).includes(norm(r.clauseText).slice(0, 40)), r.ruleId).toBeTruthy();
    }
  });

  it('report the breach before bidding and withhold the conclusion when mandatory checks need manual review', () => {
    expect(pre.policy.summary.conclusionBlocked).toBe(false);
    expect(pre.policy.summary.indicativeOutcome).toMatch(/breach in R6/i);
    expect(pre.exceptions.find((e) => e.type === 'policy-breach')?.severity).toBe('critical');
    expect(post.policy.summary.conclusionBlocked).toBe(true);
    expect(post.policy.summary.blockReasons.join(' ')).toMatch(/R6/);
    expect(post.policy.summary.indicativeOutcome).toMatch(/withheld/i);
  });
});

describe('reconciliation', () => {
  it('reads the figure the OCR used to misread as printed, with a doubt naming the readings', () => {
    // the gold set records the misread: the Jansatta edition prints 8,094.83 (₹ million) as the offer
    // size at the floor price, and the first OCR reading gives 8,084.83; the page image confirms
    // 8,094.83. The second reading gives the printed figure, and a third reading of the place
    // (ocr/figureForm.ts) settles the tie, so the edition now gives the printed figure, with a doubt
    // that names both readings. The rule that outvotes a misread one digit away, which used to set
    // this reading aside, is tested on made-up readings in tests/figureForm.test.ts.
    const g = gold.fields.find((x) => x.ocrMisread)!;
    const m = g.ocrMisread!;
    const f = pre.fields[g.id];
    expect(f.status).toBe('validated');
    expect(f.value).toBe(m.printed);
    const edition = f.candidates.filter((c) => docName(pre, c.citation.docId) === m.file);
    expect(edition.map((c) => c.value)).toEqual([m.printed]);
    expect(edition[0].doubts?.map((d) => d.rule)).toEqual(['ocr-readings-differ']);
    expect(edition[0].doubts?.[0].text).toMatch(/a third reading of the place gives/);
    expect(f.candidates.some((c) => c.value === m.read)).toBe(false);
  });

  it('sets aside data published after the appraisal date', () => {
    const snapshots = new Set(pre.docs.filter((d) => d.docType === 'PUBLIC_SNAPSHOT').map((d) => d.docId));
    const postDated = Object.values(pre.fields).flatMap((f) => (f.setAside ?? []).filter((s) => s.reason === 'post-dated'));
    expect(postDated.length).toBeGreaterThan(10);
    expect(Object.values(pre.fields).some((f) => f.primary && snapshots.has(f.primary.citation.docId))).toBe(false);
    expect(Object.values(post.fields).some((f) => f.primary && snapshots.has(f.primary.citation.docId))).toBe(true);
  });

  it('does not use a public-data snapshot until a reviewer approves it', () => {
    const unapproved = data.events.filter((e) => e.type !== 'snapshot-approved');
    const r = runCase(data, scenarioEvents('post-listing', unapproved));
    const snapshots = new Set(r.docs.filter((d) => d.docType === 'PUBLIC_SNAPSHOT').map((d) => d.docId));
    expect(Object.values(r.fields).some((f) => f.primary && snapshots.has(f.primary.citation.docId))).toBe(false);
    expect(Object.values(r.fields).some((f) => f.setAside?.some((s) => s.reason === 'not-approved'))).toBe(true);
    expect(r.exceptions.some((e) => e.type === 'source-not-approved')).toBe(true);
  });

  it('shows disagreeing sources as a conflict and never applies the proposed value', () => {
    const f = post.fields['anchor.mfPct'];
    expect(f.status).toBe('conflict');
    expect(f.conflict!.values.map((v) => v.value).sort()).toEqual([54.98, 57.72]);
    expect(f.conflict!.proposedCandidateId).toBeTruthy();
    expect(f.override ?? null).toBeNull();
    expect(post.exceptions.find((e) => e.id === `conflict:anchor.mfPct`)?.status).toBe('open');
  });

  it('holds calculations on a conflicting input until a reviewer selects a value with a rationale', () => {
    const rhp = data.docs.find((d) => d.docType === 'RHP')!;
    const abridged = data.docs.find((d) => d.docType === 'ABRIDGED_PROSPECTUS')!;
    const eps = data.candidates.find((c) => c.fieldKey === 'fin.epsDiluted' && c.period === 'FY2026' && c.citation.docId === rhp.docId)!;
    const other: Candidate = { ...eps, id: `${abridged.docId}/fin.epsDiluted@FY2026/test`, value: 9.88, rawText: '9.88', hierarchyRank: abridged.hierarchyRank, citation: { ...eps.citation, docId: abridged.docId, fileName: abridged.fileName, page: 5 } };
    const d2: CaseData = { ...data, candidates: [...data.candidates, other] };
    const held = runCase(d2);
    expect(held.fields['fin.epsDiluted@FY2026'].status).toBe('conflict');
    expect(held.metrics['peAtCap'].status).toBe('input-unresolved');
    expect(held.metrics['peAtCap'].value).toBeNull();
    const ev = [...data.events];
    ev.push(makeEvent(ev, 'conflict-resolved', analyst, { target: { kind: 'field', id: 'fin.epsDiluted@FY2026' }, before: null, after: eps.value, reason: 'Restated financial information in the RHP is the primary source', payload: { candidateId: eps.id, unit: eps.unit } }));
    const resolved = runCase(d2, ev);
    const f = resolved.fields['fin.epsDiluted@FY2026'];
    expect(f.status).toBe('reviewer-resolved');
    expect(f.override?.by).toBe(analyst.name);
    expect(f.override?.reason).toMatch(/primary source/);
    expect(f.candidates.length).toBeGreaterThanOrEqual(2); // the other reading stays on record
    expect(resolved.metrics['peAtCap'].value).toBeCloseTo(700 / 8.88, 9);
    expect(resolved.exceptions.find((e) => e.id === 'conflict:fin.epsDiluted@FY2026')?.status).toBe('resolved');
  });

  it('applies a reviewer correction with its reason and keeps the original reading', () => {
    const ev = [...data.events];
    ev.push(makeEvent(ev, 'field-corrected', reviewer, { target: { kind: 'field', id: 'fin.pat@FY2026' }, before: 508800000, after: 500000000, reason: 'Test correction', source: 'Test' }));
    const r = runCase(data, ev);
    const f = r.fields['fin.pat@FY2026'];
    expect(f.status).toBe('reviewer-corrected');
    expect(f.value).toBe(500000000);
    expect(f.primary?.value).toBe(508800000);
    expect(r.metrics['patCagr'].value).toBeCloseTo((Math.pow(500000000 / 685430000, 1 / 2) - 1) * 100, 9);
  });
});

describe('review workflow', () => {
  it('puts an approved section back to draft when a value it uses changes, and only that section', () => {
    const ev = [...data.events];
    ev.push(makeEvent(ev, 'section-approved', reviewer, { target: { kind: 'section', id: 'valuation' } }));
    ev.push(makeEvent(ev, 'section-approved', reviewer, { target: { kind: 'section', id: 'issuer' } }));
    const before = runCase(data, ev);
    const val0 = before.note.sections.find((s) => s.id === 'valuation')!;
    expect(val0.review?.status).toBe('approved');
    expect(val0.review?.stale).toBeNull();
    ev.push(makeEvent(ev, 'field-corrected', analyst, { target: { kind: 'field', id: 'fin.epsDiluted@FY2026' }, before: 8.88, after: 8.9, reason: 'Test change' }));
    const after = runCase(data, ev);
    const val = after.note.sections.find((s) => s.id === 'valuation')!;
    expect(val.review?.stale).toMatch(/Needs approval again/);
    expect(val.reviewerStatus).toBe('draft');
    expect(after.note.sections.find((s) => s.id === 'issuer')!.review?.stale).toBeNull();
    // maker-checker: the analyst who changed the value cannot approve the section that uses it
    expect(makerCheckerConflict(ev, analyst.id, val.fieldRefs ?? [])).toContain('fin.epsDiluted@FY2026');
    expect(makerCheckerConflict(ev, reviewer.id, val.fieldRefs ?? [])).toEqual([]);
  });

  it('counts the values a lookup was keyed on: the industry and business group behind the exposure limits', () => {
    const ev = [...data.events];
    ev.push(makeEvent(ev, 'section-approved', reviewer, { target: { kind: 'section', id: 'policy' } }));
    const before = runCase(data, ev);
    const pol0 = before.note.sections.find((s) => s.id === 'policy')!;
    expect(pol0.fieldRefs).toEqual(expect.arrayContaining(['exp.industry', 'issuer.industry', 'issuer.group']));
    expect(pol0.review?.stale).toBeNull();
    // the industry exposure is looked up by the issuer's industry: correcting the industry puts the
    // approved policy section back to draft
    ev.push(makeEvent(ev, 'field-corrected', analyst, { target: { kind: 'field', id: 'issuer.industry' }, before: before.fields['issuer.industry'].value, after: 'Electronics', reason: 'Test change', source: 'Test' }));
    const after = runCase(data, ev);
    expect(after.note.sections.find((s) => s.id === 'policy')!.review?.stale).toMatch(/values changed \(Industry/);
    // maker-checker: the reviewer who confirmed the business group cannot approve the policy section
    const group = before.fields['issuer.group'];
    ev.push(makeEvent(ev, 'conflict-resolved', reviewer, { target: { kind: 'field', id: 'issuer.group' }, before: null, after: group.value, reason: 'Confirmed against the source', payload: { candidateId: group.primary!.id, unit: group.unit, confirm: true } }));
    expect(makerCheckerConflict(ev, reviewer.id, pol0.fieldRefs ?? [])).toContain('issuer.group');
    // once the analyst confirms the value again it is the analyst's, and the reviewer can check it
    ev.push(makeEvent(ev, 'conflict-resolved', analyst, { target: { kind: 'field', id: 'issuer.group' }, before: null, after: group.value, reason: 'Promoters are individuals named on the cover', payload: { candidateId: group.primary!.id, unit: group.unit, confirm: true } }));
    expect(makerCheckerConflict(ev, reviewer.id, pol0.fieldRefs ?? [])).not.toContain('issuer.group');
    expect(makerCheckerConflict(ev, analyst.id, pol0.fieldRefs ?? [])).toContain('issuer.group');
  });

  it('counts what a table row stands on: the KPI and financial tables follow the figures behind them', () => {
    // the KPI section shows only a table of recalculations; it still depends on the figures they use
    const kpis0 = pre.note.sections.find((s) => s.id === 'kpis')!;
    expect(kpis0.fieldRefs).toEqual(expect.arrayContaining(['fin.revenue@FY2026', 'fin.pat@FY2026', 'fin.totalIncome@FY2026']));
    expect(pre.note.sections.find((s) => s.id === 'financials')!.fieldRefs).toEqual(expect.arrayContaining(['fin.revenue@FY2024', 'fin.pat@FY2025', 'fin.epsDiluted@FY2026']));
    const ev = [...data.events];
    ev.push(makeEvent(ev, 'section-approved', reviewer, { target: { kind: 'section', id: 'kpis' } }));
    ev.push(makeEvent(ev, 'section-approved', reviewer, { target: { kind: 'section', id: 'issuer' } }));
    expect(runCase(data, ev).note.sections.find((s) => s.id === 'kpis')!.review?.stale).toBeNull();
    // the reviewer corrects revenue: the approved KPI section is out of date, and it is no longer theirs to approve
    const revenue = pre.fields['fin.revenue@FY2026'];
    ev.push(makeEvent(ev, 'field-corrected', reviewer, { target: { kind: 'field', id: revenue.id }, before: revenue.value, after: (revenue.value as number) + 1e7, reason: 'Test change', source: 'Test', payload: { unit: revenue.unit } }));
    const after = runCase(data, ev);
    const kpis = after.note.sections.find((s) => s.id === 'kpis')!;
    expect(kpis.review?.stale).toMatch(/values changed \(Revenue from operations.*Needs approval again/);
    expect(kpis.reviewerStatus).toBe('draft');
    expect(makerCheckerConflict(ev, reviewer.id, kpis.fieldRefs ?? [])).toContain(revenue.id);
    expect(makerCheckerConflict(ev, analyst.id, kpis.fieldRefs ?? [])).toEqual([]);
    // a section that does not use revenue keeps its approval
    expect(after.note.sections.find((s) => s.id === 'issuer')!.review?.stale).toBeNull();
  });

  it('holds the industry and group limit at conditional while the business group mapping is low confidence', () => {
    // ₹18 cr is the largest amount within the industry limit; the group limit was set aside on a
    // business group read with low confidence
    const ev = [...data.events];
    ev.push(makeEvent(ev, 'parameter-changed', analyst, { at: '2026-10-14T12:00:00+05:30', after: { proposedAmountInr: 180000000 }, reason: 'Within the industry limit' }));
    const r = runCase(data, ev);
    expect(r.fields['issuer.group'].status).toBe('low-confidence');
    const r6 = r.policy.records.find((x) => x.ruleId === 'R6')!;
    expect(r6.status).toBe('conditional');
    expect(r6.inputs.map((i) => i.ref)).toContain('issuer.group');
    // a reviewer confirms the mapping: the check passes
    const group = r.fields['issuer.group'];
    ev.push(makeEvent(ev, 'conflict-resolved', reviewer, { target: { kind: 'field', id: 'issuer.group' }, before: null, after: group.value, reason: 'Promoters are individuals', payload: { candidateId: group.primary!.id, unit: group.unit, confirm: true } }));
    expect(runCase(data, ev).policy.records.find((x) => x.ruleId === 'R6')!.status).toBe('pass');
  });

  it('keeps a breach that rests on a value not yet confirmed a breach, and says what it rests on', () => {
    const r = runCase(data, data.events);
    const r6 = r.policy.records.find((x) => x.ruleId === 'R6')!;
    expect(r.fields['issuer.group'].status).toBe('low-confidence');
    expect(r6.status).toBe('fail');
    expect(r6.finding).toMatch(/; this rests on values not yet confirmed: confirm them$/);
    // a reviewer confirms the mapping: still a breach, now on confirmed values
    const ev = [...data.events];
    const group = r.fields['issuer.group'];
    ev.push(makeEvent(ev, 'conflict-resolved', reviewer, { target: { kind: 'field', id: 'issuer.group' }, before: null, after: group.value, reason: 'Promoters are individuals', payload: { candidateId: group.primary!.id, unit: group.unit, confirm: true } }));
    const after = runCase(data, ev).policy.records.find((x) => x.ruleId === 'R6')!;
    expect(after.status).toBe('fail');
    expect(after.finding).not.toMatch(/not yet confirmed/);
  });

  it('keeps a rating breach on a rating read with low confidence a breach, saying so, and sends a credit enhancement rating to a person', () => {
    const one = data.candidates.find((c) => c.fieldKey === 'rating.longTerm')!;
    const withRating = (value: string, confidence: number) => ({ ...data, candidates: [...data.candidates.filter((c) => c.fieldKey !== 'rating.longTerm'), { ...one, value, confidence }] });
    const res = runCase(withRating('BB', 0.5), data.events);
    expect(res.fields['rating.longTerm'].status).toBe('low-confidence');
    const r1 = res.policy.records.find((x) => x.ruleId === 'R1')!;
    expect(r1.status).toBe('fail');
    expect(r1.finding).toMatch(/; this rests on values not yet confirmed: confirm them$/);
    const ce = runCase(withRating(`${String(one.value)} (CE)`, one.confidence), data.events).policy.records.find((x) => x.ruleId === 'R1')!;
    expect(ce.status).toBe('manual-review');
    expect(ce.reasons.join(' ')).toContain('is a credit enhancement rating');
    // the same grade without the suffix is not sent to a person on that account
    const plain = runCase(withRating(String(one.value), one.confidence), data.events).policy.records.find((x) => x.ruleId === 'R1')!;
    expect(plain.reasons.join(' ')).not.toContain('credit enhancement');
  });

  it('closes a critical exception only when a reviewer accepts it (maker-checker)', () => {
    const breach = pre.exceptions.find((e) => e.type === 'policy-breach' && e.severity === 'critical')!;
    expect(breach.status).toBe('open');
    const ev = [...data.events];
    ev.push(makeEvent(ev, 'exception-accepted', analyst, { target: { kind: 'exception', id: breach.id }, reason: 'IC exception to be sought for the industry limit', payload: { type: breach.type, severity: breach.severity } }));
    const byMaker = runCase(data, ev).exceptions.find((e) => e.id === breach.id)!;
    expect(byMaker.status).toBe('open');
    expect(byMaker.detail).toMatch(/a reviewer must accept it/);
    ev.push(makeEvent(ev, 'exception-accepted', reviewer, { target: { kind: 'exception', id: breach.id }, reason: 'IC exception to be sought for the industry limit', payload: { type: breach.type, severity: breach.severity } }));
    const byChecker = runCase(data, ev).exceptions.find((e) => e.id === breach.id)!;
    expect(byChecker.status).toBe('accepted');
    expect(byChecker.resolution?.by).toBe(reviewer.name);
    // a non-critical exception may still be accepted by the analyst
    const low = pre.exceptions.find((e) => e.status === 'open' && e.severity === 'low')!;
    const ev2 = [...data.events];
    ev2.push(makeEvent(ev2, 'exception-accepted', analyst, { target: { kind: 'exception', id: low.id }, reason: 'Understood; not needed for the note', payload: { type: low.type, severity: low.severity } }));
    expect(runCase(data, ev2).exceptions.find((e) => e.id === low.id)!.status).toBe('accepted');
  });

  it('masks free text and audit events at the level of what they are about', () => {
    const breach = pre.exceptions.find((e) => e.type === 'policy-breach')!;
    const ev = [...data.events];
    // the analyst rewrites the policy section and the recommendation in their own words
    ev.push(makeEvent(ev, 'narrative-edited', analyst, { target: { kind: 'section', id: 'policy' }, after: 'The industry IPO book would reach 52 crore against the 50 crore limit.', reason: 'Own words' }));
    ev.push(makeEvent(ev, 'narrative-edited', analyst, { target: { kind: 'section', id: 'recommendation' }, after: 'Apply for 18 crore so the industry book stays within the limit.', reason: 'Recommendation' }));
    ev.push(makeEvent(ev, 'exception-accepted', reviewer, { target: { kind: 'exception', id: breach.id }, reason: 'IC exception to be sought for the industry limit', payload: { type: breach.type, severity: breach.severity } }));
    ev.push(makeEvent(ev, 'narrative-edited', analyst, { target: { kind: 'section', id: 'issuer' }, after: 'Tonbo Imaging makes electro-optic systems.', reason: 'Own words' }));
    const r = runCase(data, ev);
    const idx = new AccessIndex(r);
    const text = (role: typeof viewer.role) => JSON.stringify(maskNote(r.note, idx, role));
    expect(text(analyst.role)).toContain('52 crore against the 50 crore limit');
    expect(text(viewer.role)).not.toContain('52 crore against the 50 crore limit');
    expect(text(viewer.role)).not.toContain('Apply for 18 crore');
    expect(text(viewer.role)).toMatch(/Text withheld \[masked: (confidential|restricted)\]/);
    expect(text(viewer.role)).toContain('Tonbo Imaging makes electro-optic systems.'); // a public section stays readable
    // the audit trail shows each event at the level of what it acts on
    const shown = (role: typeof viewer.role) => r.events.map((e) => maskEvent(e, idx, role));
    const accepted = (role: typeof viewer.role) => shown(role).find((e) => e.type === 'exception-accepted')!;
    expect(accepted(analyst.role).reason).toMatch(/industry limit/);
    expect(accepted(viewer.role).reason).toMatch(/^\[masked: (confidential|restricted)\]$/);
    expect(accepted(viewer.role).target).toEqual({ kind: 'exception', id: breach.id });
    expect(shown(viewer.role).find((e) => e.type === 'narrative-edited' && e.target?.id === 'issuer')!.after).toMatch(/electro-optic/);
    const csv = eventsCsv(r, viewer);
    expect(csv).not.toContain('52 crore');
    expect(csv).not.toContain('IC exception to be sought');
    expect(eventsCsv(r, auditor)).toContain('IC exception to be sought');
  });

  it('masks confidential policy and exposure data for the business viewer', () => {
    const idx = new AccessIndex(pre);
    const exposureFigure = '1,160.00'; // direct capital market exposure after the proposal, in crore
    const full = JSON.stringify(maskNote(pre.note, idx, analyst.role));
    expect(full).toContain(exposureFigure);
    const masked = JSON.stringify(maskNote(pre.note, idx, viewer.role));
    expect(masked).not.toContain(exposureFigure);
    expect(masked).toContain('[masked: ');
    expect(masked).toContain('Tonbo Imaging India Limited');
  });
});

describe('wording of what a reviewer reads', () => {
  it('writes exception details as plain sentences: no internal ids, raw timestamps or period codes', () => {
    for (const r of [pre, post]) {
      expect(r.exceptions.length).toBeGreaterThan(10);
      for (const e of r.exceptions) {
        const text = `${e.title} ${e.detail}`;
        expect(text, e.id).not.toMatch(/\.\.|\(s\)|\dM\d{4}-\d{2}|\d{4}-\d{2}-\d{2}T|\b[a-z]+\.[a-zA-Z]+@|undefined|NaN/);
        expect(e.detail.trim(), e.id).toMatch(/[.?!]$/);
      }
    }
    // a date and a time the reader can use, and names instead of field ids
    const late = pre.exceptions.find((e) => e.type === 'post-dated-data')!;
    expect(late.detail).toMatch(/values from this source are dated \d{1,2} [A-Z][a-z]{2} 2026/);
    expect(late.detail).toMatch(/after the appraisal reference time \(14 Oct 2026, 23:59 IST\)/);
    // market data past three days is counted in days
    const stale = post.exceptions.find((e) => e.type === 'stale-market-data')!;
    expect(stale.detail).toMatch(/is \d+ days old at the appraisal reference time \(limit 24 hours\)\.$/);
  });

  it('says the policy and exposure inputs are synthetic only in a case that has synthetic files', () => {
    expect(pre.note.disclaimer.join(' ')).toMatch(/synthetic samples, not actual bank data/);
    const own = runCase({ ...data, docs: data.docs.map((d) => ({ ...d, fileName: d.fileName.replace(/_?SYNTHETIC/gi, ''), title: d.title.replace(/\s*\(synthetic sample\)/gi, '') })) });
    expect(own.note.disclaimer.join(' ')).not.toMatch(/synthetic/i);
    expect(own.note.disclaimer.length).toBe(pre.note.disclaimer.length - 1);
  });
});

describe('outputs', () => {
  let files: OutputFile[];
  let viewerFiles: OutputFile[];
  const get = (fs: OutputFile[], kind: OutputFile['kind']) => fs.find((f) => f.kind === kind)!;

  beforeAll(async () => {
    files = await generateOutputs(pre, analyst, '2026-10-14T18:00:00+05:30');
    viewerFiles = await generateOutputs(pre, viewer, '2026-10-14T18:00:00+05:30', ['ipo-working', 'ic-note-docx']);
  }, 300_000);

  it('writes all six files with checksums', () => {
    expect(files.map((f) => f.kind).sort()).toEqual(['audit-events', 'audit-json', 'exception-report', 'ic-note-docx', 'ic-note-pdf', 'ipo-working']);
    for (const f of files) {
      expect(f.bytes.length, f.name).toBeGreaterThan(500);
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(f.name).toContain(`v${pre.version}`);
    }
  });

  it('IPO Working: every live formula recomputes to the engine value', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(get(files, 'ipo-working').bytes as unknown as ArrayBuffer);
    const calc = wb.getWorksheet('Calculations')!;
    const ev = new Evaluator(wb);
    let formulas = 0;
    const wrong: string[] = [];
    for (let r = 5; r <= calc.rowCount; r++) {
      const v: any = calc.getCell(r, 5).value;
      if (!v || typeof v !== 'object' || !('formula' in v)) continue;
      formulas++;
      const got = ev.cell('Calculations', `E${r}`) as number;
      const engine = calc.getCell(r, 6).value as number;
      if (!close(got, engine) || ev.cell('Calculations', `G${r}`) !== 'OK') wrong.push(`${calc.getCell(r, 1).value}: formula ${got}, engine ${engine}`);
    }
    expect(formulas).toBeGreaterThanOrEqual(100);
    expect(wrong).toEqual([]);
    const pol = wb.getWorksheet('Policy')!;
    for (let r = 5; r <= pol.rowCount; r++) {
      const v: any = pol.getCell(r, 11).value;
      if (v && typeof v === 'object' && 'formula' in v) expect(ev.cell('Policy', `K${r}`), `Policy row ${r}`).toBe('yes');
    }
  });

  it('IPO Working: every stored formula result is what the formula gives, so a viewer that does not recalculate shows the same', async () => {
    // Three states: before bidding, after listing (exposure data too old, checks held at manual
    // review), and after listing with an amount inside the industry limit (a check that would be
    // conditional, held at manual review, whose numbers are within the limit).
    const within = scenarioEvents('post-listing');
    within.push(makeEvent(within, 'parameter-changed', analyst, { at: '2026-12-04T12:00:00+05:30', after: { proposedAmountInr: 180000000 }, reason: 'Within the industry limit' }));
    for (const [name, r] of [['pre-bid', pre], ['post-listing', post], ['post-listing, 18 crore', runCase(data, within)]] as const) {
      const [f] = await generateOutputs(r, analyst, '2026-12-04T18:00:00+05:30', ['ipo-working']);
      // every formula cell carries a stored result in the file itself
      const zip = await JSZip.loadAsync(f.bytes);
      for (const path of Object.keys(zip.files).filter((x) => /^xl\/worksheets\/sheet\d+\.xml$/.test(x))) {
        const xml = await zip.file(path)!.async('string');
        const bare = (xml.match(/<c [^>]*>(?:(?!<\/c>).)*<\/c>/g) ?? []).filter((c) => c.includes('<f') && !c.includes('<v>'));
        expect(bare, `${name} ${path}`).toEqual([]);
      }
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(f.bytes as unknown as ArrayBuffer);
      const ev = new Evaluator(wb);
      const wrong: string[] = [];
      let formulas = 0;
      wb.eachSheet((ws) =>
        ws.eachRow((row) =>
          row.eachCell((c) => {
            const v: any = c.value;
            if (!v || typeof v !== 'object' || !('formula' in v)) return;
            formulas++;
            const got = ev.cell(ws.name, c.address);
            // the library reads a stored 0 back as no result; the check above shows the file has one
            const stored = v.result ?? 0;
            const same = typeof got === 'number' && typeof stored === 'number' ? close(got, stored) : got === stored;
            if (!same) wrong.push(`${name} ${ws.name}!${c.address}: stored ${JSON.stringify(stored)}, formula gives ${JSON.stringify(got)}`);
          }),
        ),
      );
      expect(formulas, name).toBeGreaterThan(300);
      expect(wrong, name).toEqual([]);
    }
  });

  it('IPO Working: changing a parameter recalculates the linked formulas', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(get(files, 'ipo-working').bytes as unknown as ArrayBuffer);
    wb.getWorksheet('Parameters')!.getCell('B6').value = 250000000; // proposed amount: 25 crore
    const calc = wb.getWorksheet('Calculations')!;
    let row = 0;
    calc.eachRow((r, n) => {
      if (r.getCell(1).value === 'proposedShares') row = n;
    });
    expect(row).toBeGreaterThan(0);
    expect(new Evaluator(wb).cell('Calculations', `E${row}`)).toBe(Math.floor(250000000 / 700 / 21) * 21);
    // a blank bid price means the cap; typing a bid price below the cap changes the lots
    wb.getWorksheet('Parameters')!.getCell('B7').value = 680;
    expect(new Evaluator(wb).cell('Calculations', `E${row}`)).toBe(Math.floor(250000000 / 680 / 21) * 21);
  });

  it('IC note (Word): template sections, cited values and the decision-support disclaimer', async () => {
    const zip = await JSZip.loadAsync(get(files, 'ic-note-docx').bytes);
    const xml = await zip.file('word/document.xml')!.async('string');
    const text = xml.replace(/<[^>]+>/g, ' ');
    expect(text).toContain('Tonbo Imaging India Limited');
    for (const s of pre.note.sections.filter((x) => x.applicable)) expect(text, s.title).toContain(s.title.replace(/&/g, '&amp;'));
    expect(text).toMatch(/S1/); // source keys
    expect(norm(text)).toMatch(/decision support|not an investment decision|indicative/);
    // the title and every section title use Word's own styles, so the file has an outline
    expect(xml).toContain('<w:pStyle w:val="Title"/>');
    expect((xml.match(/<w:pStyle w:val="Heading1"\/>/g) ?? []).length).toBe(pre.note.sections.length);
    const core = await zip.file('docProps/core.xml')!.async('string');
    expect(core).toContain('<cp:lastModifiedBy>VeriIPO</cp:lastModifiedBy>');
  });

  it('IC note: a draft until the approver signs it off, and a draft again when the case changes', () => {
    const at = '2026-10-14T18:00:00+05:30';
    const draft = buildNoteDoc(pre, analyst, at);
    expect(draft.title).toMatch(/\(draft\)$/);
    expect(draft.headerText).toContain('(draft)');
    expect(draft.subject).toBe('Draft Investment Committee note');
    expect(JSON.stringify(draft.blocks)).toContain('About this draft');

    const ev = [...data.events];
    ev.push(makeEvent(ev, 'narrative-edited', analyst, { target: { kind: 'section', id: 'recommendation' }, after: 'Apply for the proposed amount, subject to an IC exception for the industry limit.', reason: 'Recommendation' }));
    ev.push(makeEvent(ev, 'note-submitted', analyst, { target: { kind: 'note', id: data.caseId } }));
    ev.push(makeEvent(ev, 'note-approved', approver, { target: { kind: 'note', id: data.caseId } }));
    const signed = runCase(data, ev);
    expect(signed.state.note.status).toBe('approved');
    const doc = buildNoteDoc(signed, analyst, at);
    expect(`${doc.title} ${doc.headerText} ${doc.subject}`).not.toMatch(/draft/i);
    const body = JSON.stringify(doc.blocks);
    expect(body).toContain('About this note');
    expect(body).not.toContain('About this draft');
    expect(body).toContain(`Approved by ${approver.name}`);
    expect(signed.note.disclaimer[0]).toMatch(/signed off by the approver/);

    // a later change to the case returns the note to draft, and the file says so again
    ev.push(makeEvent(ev, 'parameter-changed', analyst, { after: { proposedAmountInr: 150000000 }, reason: 'Smaller ticket' }));
    const again = buildNoteDoc(runCase(data, ev), analyst, at);
    expect(again.title).toMatch(/\(draft\)$/);
    expect(JSON.stringify(again.blocks)).toContain('About this draft');
  });

  it('IC note (PDF): a valid multi-page PDF', () => {
    const pdf = get(files, 'ic-note-pdf').bytes;
    const head = new TextDecoder().decode(pdf.slice(0, 8));
    expect(head.startsWith('%PDF-')).toBe(true);
    const pages = new TextDecoder('latin1').decode(pdf).match(/\/Type\s*\/Page\b/g) ?? [];
    expect(pages.length).toBeGreaterThanOrEqual(5);
  });

  it('exception report and audit export: complete, and the audit hash chain verifies', async () => {
    const csv = new TextDecoder().decode(get(files, 'exception-report').bytes);
    expect(csv.split('\n')[0]).toMatch(/type/i);
    const audit = JSON.parse(new TextDecoder().decode(get(files, 'audit-json').bytes));
    expect(audit.events.length).toBe(pre.events.length);
    const chain = audit.events.map(({ prevHash, hash, ...event }: any) => ({ event, prevHash, hash }));
    expect((await verifyChain(chain)).ok).toBe(true);
    expect(audit.chainHead).toBe(chain[chain.length - 1].hash);
    expect(audit.chainCheck).toEqual({ verified: true, brokenAt: null, eventsWithoutStoredHash: [] });
    // the case file's events carry the links stored when they were recorded
    expect(pre.events.every((e) => e.seal)).toBe(true);
    expect((await verifyStoredChain(pre.events)).ok).toBe(true);
    expect(audit.documents.every((d: any) => /^[0-9a-f]{64}$/.test(d.sha256))).toBe(true);
  });

  it('masks confidential values in the viewer exports', async () => {
    const zip = await JSZip.loadAsync(get(viewerFiles, 'ic-note-docx').bytes);
    const xml = await zip.file('word/document.xml')!.async('string');
    expect(xml).not.toContain('1,160.00');
    expect(xml).toContain('masked');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(get(viewerFiles, 'ipo-working').bytes as unknown as ArrayBuffer);
    const values: string[] = [];
    wb.getWorksheet('Policy')!.eachRow((r) => r.eachCell((c) => values.push(String(c.value))));
    expect(values.join(' ')).not.toMatch(/Aerospace & Defence: ₹52\.00 cr/);
  });
});

void approver;
void auditor;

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
import { AccessIndex, maskNote } from '../src/engine/security/access';
import { verifyChain } from '../src/engine/output/audit';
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
  it('sets aside an OCR misread instead of raising a false conflict', () => {
    const f = pre.fields['val.peerPeAvg'];
    expect(f.status).toBe('validated');
    expect(f.value).toBe(81.62);
    const g = gold.fields.find((x) => x.id === 'val.peerPeAvg')!.ocrMisread!;
    const s = f.setAside?.find((x) => x.reason === 'ocr-outlier');
    expect(s?.detail).toContain(String(g.read));
    expect(f.candidates.some((c) => c.value === g.read && docName(pre, c.citation.docId) === g.file)).toBe(true);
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

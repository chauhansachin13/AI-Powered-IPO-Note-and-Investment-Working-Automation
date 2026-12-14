// The IPO Working: an Excel workbook in which every calculation is a live formula over the
// cited inputs, so a reviewer can trace and re-run each number in Excel itself.
//   Cover        case, proposal, outcome, check totals, colour key
//   Parameters   case parameters (named cells)
//   Inputs       every field: value, unit, status, confidence, source document, page, excerpt
//   Financials   statement view linked to Inputs and Calculations
//   Calculations each metric as a live formula, the engine's unrounded value and a check
//   Policy       policy checks, a live re-test of each numeric check, utilisation and headroom
//   Exceptions   the exception register
//   Sources      the document register (doc ID, type, version, owner, class, checksum, ingestion)
//   Tables       extracted tables (peers, anchor allocations, selling shareholders, books...)
//   Audit        the event log
// Values above the exporting user's clearance are masked and their formulas are not written.

import ExcelJS from 'exceljs';
import type { MetricRecord, Role, TableValue, Unit } from '../types';
import type { CaseResult } from '../pipeline';
import { AccessIndex, canSee, classificationFor, maskEvent, maskText, ROLE_LABELS } from '../security/access';
import { citeLabel, sourceKeys, type ExportUser } from './noteModel';
import { DOC_TYPE_LABELS } from '../catalog/sources';
import { EXCEPTION_TYPE_LABELS } from '../exceptions/build';
import { periodLabel } from '../catalog/periods';
import { fmtDate, fmtDateTime } from '../util/dates';
import { FIELD_MAP } from '../catalog/fields';

const C = {
  ink: 'FF1A1A1A',
  muted: 'FF6B6B6B',
  input: 'FF1F4E79', // extracted inputs: blue
  calc: 'FF1A1A1A', // formulas: black
  header: 'FFE8EDF3',
  band: 'FFF7F9FB',
  bad: 'FFFBEAEA',
  warn: 'FFFFF6E5',
  good: 'FFEAF4EA',
  line: 'FFC8C8C8',
};

const NUMFMT: Partial<Record<Unit, string>> = {
  INR: '#,##0;(#,##0)',
  INR_PER_SHARE: '#,##0.00;(#,##0.00)',
  PCT: '0.00"%";(0.00"%")',
  TIMES: '0.00"x";(0.00"x")',
  SHARES: '#,##0',
  COUNT: '#,##0',
  DAYS: '#,##0.0',
  DATE: 'dd-mmm-yyyy',
};
const CRORE = '#,##0.00;(#,##0.00)';

const dateOf = (iso: string): Date | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
};

function headerRow(ws: ExcelJS.Worksheet, row: number, labels: string[]) {
  const r = ws.getRow(row);
  labels.forEach((l, i) => {
    const c = r.getCell(i + 1);
    c.value = l;
    c.font = { bold: true, color: { argb: C.ink } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: C.header } };
    c.alignment = { vertical: 'middle', wrapText: true };
    c.border = { bottom: { style: 'thin', color: { argb: C.line } } };
  });
  r.height = 30;
}

function title(ws: ExcelJS.Worksheet, text: string, sub?: string) {
  ws.getCell('A1').value = text;
  ws.getCell('A1').font = { bold: true, size: 14, color: { argb: C.ink } };
  if (sub) {
    ws.getCell('A2').value = sub;
    ws.getCell('A2').font = { italic: true, color: { argb: C.muted } };
  }
}

const OK_FIELD = new Set(['validated', 'single-source', 'low-confidence', 'reviewer-corrected', 'reviewer-resolved', 'analyst-input']);

export async function buildIpoWorkingXlsx(result: CaseResult, user: ExportUser, generatedAt: string): Promise<Uint8Array> {
  const idx = new AccessIndex(result);
  const role: Role = user.role;
  const keys = sourceKeys(result.docs);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'VeriIPO';
  wb.title = `IPO Working - ${result.note.title}`;
  wb.created = new Date(generatedAt);
  wb.calcProperties = { fullCalcOnLoad: true };
  const issuer = typeof result.fields['issuer.name']?.value === 'string' ? (result.fields['issuer.name'].value as string) : 'Issuer';
  const classification = classificationFor(role, result.docs);
  const fieldsSorted = Object.values(result.fields).sort((a, b) => (a.fieldKey === b.fieldKey ? (a.period ?? '').localeCompare(b.period ?? '') : 0));

  // sheets in display order
  const cover = wb.addWorksheet('Cover', { views: [{ showGridLines: false }] });
  const pars = wb.addWorksheet('Parameters', { views: [{ showGridLines: false }] });
  const inputs = wb.addWorksheet('Inputs', { views: [{ state: 'frozen', xSplit: 2, ySplit: 4 }] });
  const fin = wb.addWorksheet('Financials', { views: [{ state: 'frozen', xSplit: 1, ySplit: 4, showGridLines: false }] });
  const calc = wb.addWorksheet('Calculations', { views: [{ state: 'frozen', xSplit: 2, ySplit: 4 }] });
  const pol = wb.addWorksheet('Policy', { views: [{ state: 'frozen', ySplit: 4 }] });
  const exc = wb.addWorksheet('Exceptions', { views: [{ state: 'frozen', ySplit: 4 }] });
  const src = wb.addWorksheet('Sources', { views: [{ state: 'frozen', ySplit: 4 }] });
  const tabs = wb.addWorksheet('Tables', { views: [{ showGridLines: false }] });
  const aud = wb.addWorksheet('Audit', { views: [{ state: 'frozen', ySplit: 4 }] });

  // ------------------------------------------------------------------ Parameters
  title(pars, 'Case parameters', 'Change a parameter here and every linked formula recalculates in Excel');
  headerRow(pars, 4, ['Parameter', 'Value', 'Unit', 'Name']);
  const p = result.params;
  const paramRows: [string, string, unknown, Unit | 'TEXT'][] = [
    ['appraisalDate', 'Appraisal date', dateOf(p.appraisalDate), 'DATE'],
    ['proposedAmountInr', 'Proposed investment amount', p.proposedAmountInr, 'INR'],
    ['bidPrice', 'Bid price (blank = cap of the price band)', p.bidPrice, 'INR_PER_SHARE'],
    ['acquisitionPrice', 'Acquisition price (blank = final issue price or bid price)', p.acquisitionPrice ?? null, 'INR_PER_SHARE'],
    ['bidCategory', 'Bid category', p.bidCategory, 'TEXT'],
    ['board', 'Board', p.board, 'TEXT'],
  ];
  const paramCell: Record<string, string> = {};
  paramRows.forEach(([key, label, v, unit], i) => {
    const r = 5 + i;
    pars.getCell(r, 1).value = label;
    const c = pars.getCell(r, 2);
    c.value = (v ?? null) as ExcelJS.CellValue;
    c.font = { color: { argb: C.input } };
    if (NUMFMT[unit as Unit]) c.numFmt = NUMFMT[unit as Unit]!;
    pars.getCell(r, 3).value = unit;
    const name = key.replace(/^./, (x) => x.toUpperCase());
    pars.getCell(r, 4).value = name;
    wb.definedNames.add(`Parameters!$B$${r}`, name);
    paramCell[key] = `Parameters!$B$${r}`;
  });
  pars.columns = [{ width: 52 }, { width: 20 }, { width: 16 }, { width: 22 }];

  // ------------------------------------------------------------------ Inputs
  title(inputs, 'Inputs: extracted and reviewed values', 'Blue values are read from the cited source (or entered by a reviewer, see Status). Money is in rupees; column F shows rupees crore.');
  const inCols = ['Field ID', 'Field', 'Period', 'Value', 'Unit', 'Value (₹ crore)', 'Status', 'Confidence', 'Source', 'Document', 'Page', 'Locator', 'Excerpt', 'Method', 'Other readings', 'Class', 'Notes'];
  headerRow(inputs, 4, inCols);
  const fieldRow: Record<string, number> = {};
  let r = 5;
  for (const f of fieldsSorted) {
    const def = FIELD_MAP[f.fieldKey];
    const lvl = idx.field(f.id);
    const visible = canSee(role, lvl);
    const row = inputs.getRow(r);
    fieldRow[f.id] = r;
    row.getCell(1).value = f.id;
    row.getCell(2).value = f.label;
    row.getCell(3).value = f.period ? periodLabel(f.period) : '';
    const vc = row.getCell(4);
    const hasValue = OK_FIELD.has(f.status) || f.status === 'conflict';
    if (!visible) vc.value = maskText(lvl);
    else if (!hasValue || f.value === null || f.value === undefined) vc.value = null;
    else if (typeof f.value === 'number') vc.value = f.value;
    else if (typeof f.value === 'string') vc.value = f.unit === 'DATE' && dateOf(f.value) ? dateOf(f.value) : f.value;
    else if (Array.isArray(f.value)) vc.value = f.value.join('; ');
    else vc.value = `Table, ${(f.value as TableValue).rows.length} rows (see Tables)`;
    vc.font = { color: { argb: f.status === 'reviewer-corrected' || f.status === 'analyst-input' || f.status === 'reviewer-resolved' ? 'FF5B2C83' : C.input } };
    if (NUMFMT[f.unit]) vc.numFmt = NUMFMT[f.unit]!;
    row.getCell(5).value = f.unit;
    if (f.unit === 'INR' && visible && typeof f.value === 'number') {
      row.getCell(6).value = { formula: `D${r}/10^7`, result: f.value / 1e7 };
      row.getCell(6).numFmt = CRORE;
    }
    row.getCell(7).value = f.status === 'not-applicable' ? `not applicable${f.applicability ? `: ${f.applicability}` : ''}` : f.status;
    row.getCell(8).value = hasValue ? Math.round(f.confidence * 100) / 100 : null;
    const c = f.primary?.citation;
    if (c && visible) {
      row.getCell(9).value = citeLabel(c, keys);
      row.getCell(10).value = result.docs.find((d) => d.docId === c.docId)?.title ?? c.fileName;
      row.getCell(11).value = c.page ?? null;
      row.getCell(12).value = c.locator ?? c.section ?? '';
      row.getCell(13).value = (c.excerpt ?? '').slice(0, 300);
      row.getCell(14).value = f.primary?.method ?? '';
    } else if (f.override) {
      // a value accepted from a checked AI reading keeps the page it was read from
      const oc = visible ? f.override.citation ?? null : null;
      row.getCell(9).value = oc ? citeLabel(oc, keys) : 'Reviewer';
      row.getCell(10).value = `${f.override.kind} by ${f.override.by}, ${fmtDateTime(f.override.at)}`;
      if (oc) {
        row.getCell(11).value = oc.page ?? null;
        row.getCell(12).value = oc.locator ?? oc.section ?? '';
      }
      row.getCell(13).value = `${f.override.reason}${f.override.source ? ` (source: ${f.override.source})` : ''}`;
      // only a value accepted from a recorded reading is marked (review/events.ts); without a citation it was changed before it was recorded
      if (f.override.ai) row.getCell(14).value = `AI reading, checked${f.override.citation ? '' : ' (value changed by the person)'} and accepted`;
    }
    if (visible) {
      const others = f.candidates.filter((x) => x.id !== f.primary?.id).slice(0, 4);
      row.getCell(15).value = others.map((x) => `${citeLabel(x.citation, keys)}: ${typeof x.value === 'number' || typeof x.value === 'string' ? x.value : '...'}${f.setAside?.some((s) => s.candidateId === x.id) ? ' (set aside)' : ''}`).join('; ');
    }
    row.getCell(16).value = lvl;
    row.getCell(17).value = [...(f.notes ?? []), f.stale?.status === 'stale' ? f.stale.message : '', def?.mandatory === 'critical' && f.status === 'missing' ? 'Critical field missing' : ''].filter(Boolean).join('; ');
    if (f.status === 'conflict' || f.status === 'missing' && def?.mandatory === 'critical') row.getCell(7).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: C.bad } };
    else if (f.status === 'low-confidence') row.getCell(7).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: C.warn } };
    r++;
  }
  inputs.columns = [{ width: 30 }, { width: 38 }, { width: 10 }, { width: 22 }, { width: 13 }, { width: 14 }, { width: 18 }, { width: 10 }, { width: 14 }, { width: 34 }, { width: 7 }, { width: 28 }, { width: 50 }, { width: 12 }, { width: 40 }, { width: 13 }, { width: 50 }];
  inputs.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: inCols.length } };

  // ------------------------------------------------------------------ Calculations
  title(calc, 'Calculations', 'Column E is a live Excel formula over the Inputs; column F is the engine value (unrounded); column G checks they agree');
  const calcCols = ['Metric ID', 'Calculation', 'Period', 'Unit', 'Value (live formula)', 'Engine value', 'Check', 'Value (₹ crore)', 'Formula', 'Inputs', 'Status', 'Reported by issuer', 'Reported source', 'Reported vs computed', 'Notes'];
  headerRow(calc, 4, calcCols);
  const metricRow: Record<string, number> = {};
  const metrics = Object.values(result.metrics);
  metrics.forEach((m, i) => (metricRow[m.id] = 5 + i));
  const refFor = (m: MetricRecord, i: number): string | null => {
    const inp = m.inputs[i];
    if (!inp) return null;
    if (inp.kind === 'field') {
      const row = fieldRow[inp.ref];
      const f = result.fields[inp.ref];
      if (!row || !f || (typeof f.value !== 'number' && f.unit !== 'DATE') || f.fieldKey === 'val.peers') return inp.value === null ? null : String(inp.value);
      return `Inputs!$D$${row}`;
    }
    if (inp.kind === 'metric') {
      const row = metricRow[inp.ref.replace(/^metric:/, '')];
      return row ? `$E$${row}` : null;
    }
    const pk = inp.ref.replace(/^param:/, '');
    return paramCell[pk] ?? (inp.value === null ? null : String(inp.value));
  };
  const formulaFor = (m: MetricRecord): string | null => {
    if (!m.xl || m.status !== 'ok') return null;
    let ok = true;
    const f = m.xl
      .replace(/\{\*\}/g, () => m.inputs.map((_, i) => refFor(m, i) ?? ((ok = false), '0')).join(','))
      .replace(/\{p:(\w+)\}/g, (_, k) => paramCell[k] ?? ((ok = false), '0'))
      .replace(/\{(\d+)\}/g, (_, d) => refFor(m, +d) ?? ((ok = false), '0'));
    return ok ? f : null;
  };
  metrics.forEach((m) => {
    const row = calc.getRow(metricRow[m.id]);
    const lvl = idx.metric(m.id);
    const visible = canSee(role, lvl);
    row.getCell(1).value = m.id;
    row.getCell(2).value = m.label;
    row.getCell(3).value = m.period ? periodLabel(m.period) : '';
    row.getCell(4).value = m.unit;
    const vc = row.getCell(5);
    const fc = row.getCell(6);
    if (!visible) {
      vc.value = maskText(lvl);
    } else if (m.status === 'ok' && m.value !== null) {
      const f = formulaFor(m);
      vc.value = f ? { formula: f, result: m.value } : m.value;
      fc.value = m.value;
      row.getCell(7).value = f ? { formula: `IF(ABS(E${row.number}-F${row.number})<=1E-9*MAX(1,ABS(F${row.number})),"OK","CHECK")`, result: 'OK' } : 'value only';
      if (NUMFMT[m.unit]) {
        vc.numFmt = NUMFMT[m.unit]!;
        fc.numFmt = m.unit === 'INR' ? '0.0000' : '0.000000';
      }
      if (m.unit === 'PCT' && Math.abs(m.value) < 1 && m.value !== 0) vc.numFmt = '0.0000"%"';
      if (m.unit === 'INR') {
        row.getCell(8).value = { formula: `E${row.number}/10^7`, result: m.value / 1e7 };
        row.getCell(8).numFmt = CRORE;
      }
    } else {
      vc.value = m.status.replace(/-/g, ' ');
      vc.font = { italic: true, color: { argb: C.muted } };
      row.getCell(7).value = '';
    }
    row.getCell(9).value = m.formula;
    row.getCell(10).value = visible ? m.inputs.map((x) => `${x.label}${x.citation ? ` [${citeLabel(x.citation, keys)}]` : ''}`).join('; ') : '';
    row.getCell(11).value = m.status;
    if (m.reported && visible) {
      row.getCell(12).value = m.reported.value;
      if (NUMFMT[m.unit]) row.getCell(12).numFmt = NUMFMT[m.unit]!;
      row.getCell(13).value = citeLabel(m.reported.citation, keys);
      row.getCell(14).value = m.messages.some((x) => /for reference/.test(x)) ? 'definition differs' : m.reported.withinTolerance ? 'within rounding' : 'differs';
    }
    row.getCell(15).value = m.messages.join('; ');
    if (m.status !== 'ok' && m.status !== 'not-applicable') row.getCell(11).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: C.warn } };
  });
  calc.columns = [{ width: 30 }, { width: 44 }, { width: 10 }, { width: 13 }, { width: 22 }, { width: 22 }, { width: 9 }, { width: 14 }, { width: 60 }, { width: 70 }, { width: 18 }, { width: 18 }, { width: 14 }, { width: 18 }, { width: 50 }];
  calc.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: calcCols.length } };
  const calcLast = 4 + metrics.length;

  // ------------------------------------------------------------------ Financials
  title(fin, `Financial summary: ${issuer}`, 'Rupees crore unless stated; restated consolidated figures from the RHP. Blue = linked to Inputs, black = linked to Calculations.');
  const periods = [...result.resolved.periods.annual, ...result.resolved.periods.stub];
  headerRow(fin, 4, ['Item', ...periods.map(periodLabel)]);
  const finRows: [string, 'f' | 'm', string, 'cr' | 'pct' | 'x' | 'rs' | 'days'][] = [
    ['Revenue from operations', 'f', 'fin.revenue', 'cr'],
    ['Other income', 'f', 'fin.otherIncome', 'cr'],
    ['Total income', 'f', 'fin.totalIncome', 'cr'],
    ['EBITDA (calculated)', 'm', 'ebitda', 'cr'],
    ['EBITDA margin', 'm', 'ebitdaMargin', 'pct'],
    ['Finance costs', 'f', 'fin.financeCost', 'cr'],
    ['Depreciation and amortisation', 'f', 'fin.depreciation', 'cr'],
    ['Profit before tax', 'f', 'fin.pbt', 'cr'],
    ['Profit after tax', 'f', 'fin.pat', 'cr'],
    ['PAT margin', 'm', 'patMargin', 'pct'],
    ['Diluted EPS (₹)', 'f', 'fin.epsDiluted', 'rs'],
    ['Revenue growth', 'm', 'revenueGrowth', 'pct'],
    ['', 'f', '', 'cr'],
    ['Total equity', 'f', 'fin.totalEquity', 'cr'],
    ['Total borrowings', 'm', 'totalDebt', 'cr'],
    ['Cash and cash equivalents', 'f', 'fin.cash', 'cr'],
    ['Net debt', 'm', 'netDebt', 'cr'],
    ['Debt to equity (x)', 'm', 'debtEquity', 'x'],
    ['Return on equity', 'm', 'roe', 'pct'],
    ['Return on capital employed', 'm', 'roce', 'pct'],
    ['', 'f', '', 'cr'],
    ['Net cash from operating activities', 'f', 'fin.cfo', 'cr'],
    ['Capital expenditure', 'f', 'fin.capex', 'cr'],
    ['Free cash flow', 'm', 'fcf', 'cr'],
    ['Working capital days (closing balances)', 'm', 'workingCapitalDays', 'days'],
  ];
  finRows.forEach(([label, kind, key, fmt], i) => {
    const row = fin.getRow(5 + i);
    row.getCell(1).value = label;
    if (!key) return;
    periods.forEach((P, j) => {
      const c = row.getCell(2 + j);
      const id = `${key}@${P}`;
      let ref: string | null = null;
      let val: number | null = null;
      let visible = true;
      if (kind === 'f') {
        const f = result.fields[id];
        visible = canSee(role, idx.field(id));
        if (f && OK_FIELD.has(f.status) && typeof f.value === 'number' && fieldRow[id]) {
          ref = `Inputs!$D$${fieldRow[id]}`;
          val = f.value;
        }
      } else {
        const m = result.metrics[id];
        visible = canSee(role, idx.metric(id));
        if (m && m.status === 'ok' && m.value !== null) {
          ref = `Calculations!$E$${metricRow[id]}`;
          val = m.value;
        }
      }
      if (!visible) c.value = '[masked]';
      else if (ref === null || val === null) {
        c.value = 'n/a';
        c.font = { color: { argb: C.muted } };
        c.alignment = { horizontal: 'right' };
      } else {
        const div = fmt === 'cr' ? '/10^7' : '';
        c.value = { formula: `${ref}${div}`, result: fmt === 'cr' ? val / 1e7 : val };
        c.numFmt = fmt === 'cr' ? CRORE : fmt === 'pct' ? '0.00"%";(0.00"%")' : fmt === 'x' ? '0.00"x"' : fmt === 'days' ? '#,##0' : '#,##0.00;(#,##0.00)';
        c.font = { color: { argb: kind === 'f' ? C.input : C.calc } };
      }
    });
  });
  fin.getRow(5 + finRows.length + 1).getCell(1).value = 'Part-year figures are not annualised. n/a: not disclosed in the source or not computable (see Calculations).';
  fin.getRow(5 + finRows.length + 1).getCell(1).font = { italic: true, color: { argb: C.muted } };
  fin.columns = [{ width: 42 }, ...periods.map(() => ({ width: 14 }))];

  // ------------------------------------------------------------------ Policy
  title(pol, 'Investment Policy checks', `${result.policy.summary.indicativeOutcome}`);
  const live: Record<string, { metric: string; op: string; param: string }> = {
    R2: { metric: 'mcapAtCap', op: '>=', param: 'pol.minMcap' },
    R4: { metric: 'publicFloatPost', op: '>=', param: 'pol.minFreeFloat' },
    R5: { metric: 'bankHoldingPct', op: '<', param: 'pol.maxBankHolding' },
    R6: { metric: 'industryAfter', op: '<=', param: 'pol.maxIndustryGroup' },
    R8: { metric: 'issuerAfter', op: '<=', param: 'pol.maxIssuer' },
    R9: { metric: 'annualAfter', op: '<=', param: 'pol.annualLimit' },
    R10: { metric: 'directCmeAfterPct', op: '<=', param: 'pol.cmeDirectPct' },
    R11: { metric: 'aggregateCmeAfterPct', op: '<=', param: 'pol.cmeAggregatePct' },
    R12: { metric: 'ipoBookAfter', op: '<=', param: 'pol.ipoSubLimit' },
    R13: { metric: 'exposureAgeDays', op: '<=', param: 'pol.exposureMaxAgeDays' },
  };
  const polCols = ['Rule', 'Check', 'Clause', 'Mandatory', 'Threshold', 'Threshold value', 'Actual', 'Actual value', 'Live re-test', 'Engine status', 'Agrees', 'Finding', 'Reasons', 'Clause text (from the policy)', 'Reviewer note'];
  headerRow(pol, 4, polCols);
  const polVisible = canSee(role, 'CONFIDENTIAL');
  result.policy.records.forEach((rec, i) => {
    const row = pol.getRow(5 + i);
    const lvl = idx.rule(rec.ruleId);
    const visible = canSee(role, lvl);
    row.getCell(1).value = rec.ruleId;
    row.getCell(2).value = rec.rule;
    row.getCell(3).value = polVisible ? rec.clause : maskText('CONFIDENTIAL');
    row.getCell(4).value = rec.mandatory ? 'Yes' : 'No';
    if (!visible) {
      row.getCell(5).value = maskText(lvl);
      row.getCell(10).value = maskText(lvl);
      return;
    }
    row.getCell(5).value = rec.threshold;
    row.getCell(7).value = rec.actual;
    // the comparison the check made ("less than" or "not above", as the clause words it); none when
    // the check is not in the policy, or compares something the formula does not (an age counted
    // from the date a person confirmed the exposure figures current)
    const L0 = rec.status === 'not-applicable' || rec.comparison === null ? undefined : live[rec.ruleId];
    const L = L0 && rec.comparison ? { ...L0, op: rec.comparison } : L0;
    const pr = L ? fieldRow[L.param] : undefined;
    const mr = L ? metricRow[L.metric] : undefined;
    const m = L ? result.metrics[L.metric] : undefined;
    if (L && pr && mr && m && m.status === 'ok') {
      row.getCell(6).value = { formula: `Inputs!$D$${pr}`, result: result.fields[L.param]?.value as number };
      row.getCell(8).value = { formula: `Calculations!$E$${mr}`, result: m.value as number };
      const unit = m.unit;
      if (NUMFMT[unit]) {
        row.getCell(6).numFmt = NUMFMT[unit]!;
        row.getCell(8).numFmt = NUMFMT[unit]!;
      }
      // the stored results are worked out from the same two numbers the formulas read, so a reader
      // that does not recalculate (a viewer, a script) shows what Excel shows after it does
      const limit = result.fields[L.param]?.value as number;
      const actual = m.value as number;
      const within = L.op === '>=' ? actual >= limit : L.op === '<' ? actual < limit : actual <= limit;
      const retest = within ? 'within' : 'breach';
      const agrees = (within && (rec.status === 'pass' || rec.status === 'conditional')) || (!within && rec.status === 'fail') || rec.status === 'manual-review';
      row.getCell(9).value = { formula: `IF(H${row.number}${L.op}F${row.number},"within","breach")`, result: retest };
      row.getCell(11).value = {
        formula: `IF(OR(AND(I${row.number}="within",OR(J${row.number}="pass",J${row.number}="conditional")),AND(I${row.number}="breach",J${row.number}="fail"),J${row.number}="manual-review"),"yes","CHECK")`,
        result: agrees ? 'yes' : 'CHECK',
      };
    }
    row.getCell(10).value = rec.status;
    row.getCell(10).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rec.status === 'pass' ? C.good : rec.status === 'fail' ? C.bad : C.warn } };
    row.getCell(12).value = rec.finding ?? '';
    row.getCell(13).value = rec.reasons.join(' | ');
    row.getCell(14).value = rec.clauseText ?? '';
    row.getCell(15).value = rec.reviewerNote ?? '';
  });
  // utilisation block with live arithmetic
  const ub = 5 + result.policy.records.length + 2;
  pol.getCell(ub, 1).value = 'Limit utilisation and headroom (₹ crore)';
  pol.getCell(ub, 1).font = { bold: true };
  headerRow(pol, ub + 1, ['Rule', 'Limit', 'Limit amount', 'Existing', 'Proposed', 'After proposal', 'Headroom', 'Used %']);
  result.policy.records
    .filter((x) => x.utilisation)
    .forEach((rec, i) => {
      const u = rec.utilisation!;
      const row = pol.getRow(ub + 2 + i);
      const n = row.number;
      row.getCell(1).value = rec.ruleId;
      row.getCell(2).value = rec.rule;
      if (!canSee(role, idx.rule(rec.ruleId))) {
        row.getCell(3).value = maskText(idx.rule(rec.ruleId));
        return;
      }
      row.getCell(3).value = u.limit / 1e7;
      row.getCell(4).value = u.used / 1e7;
      row.getCell(5).value = u.proposed / 1e7;
      row.getCell(6).value = { formula: `D${n}+E${n}`, result: (u.used + u.proposed) / 1e7 };
      row.getCell(7).value = { formula: `C${n}-F${n}`, result: (u.limit - u.used - u.proposed) / 1e7 };
      row.getCell(8).value = { formula: `F${n}/C${n}*100`, result: ((u.used + u.proposed) / u.limit) * 100 };
      for (const k of [3, 4, 5, 6, 7]) row.getCell(k).numFmt = CRORE;
      row.getCell(8).numFmt = '0.0"%"';
      if (u.headroom < 0) row.getCell(7).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: C.bad } };
    });
  pol.columns = [{ width: 7 }, { width: 44 }, { width: 11 }, { width: 10 }, { width: 34 }, { width: 18 }, { width: 34 }, { width: 18 }, { width: 12 }, { width: 14 }, { width: 9 }, { width: 60 }, { width: 70 }, { width: 60 }, { width: 30 }];

  // ------------------------------------------------------------------ Exceptions
  title(exc, 'Exception register', `${result.exceptions.filter((e) => e.status === 'open').length} open of ${result.exceptions.length}`);
  const excCols = ['ID', 'Severity', 'Type', 'Item', 'Detail', 'Status', 'Resolved or accepted by', 'When', 'Rationale', 'Selected value', 'Source', 'Citations'];
  headerRow(exc, 4, excCols);
  result.exceptions.forEach((e, i) => {
    const row = exc.getRow(5 + i);
    const lvl = idx.exception(e);
    const visible = canSee(role, lvl);
    row.getCell(1).value = e.id;
    row.getCell(2).value = e.severity;
    row.getCell(3).value = EXCEPTION_TYPE_LABELS[e.type];
    row.getCell(4).value = visible ? e.title : maskText(lvl);
    row.getCell(5).value = visible ? e.detail : '';
    row.getCell(6).value = e.status;
    row.getCell(7).value = e.resolution?.by ?? '';
    row.getCell(8).value = e.resolution ? fmtDateTime(e.resolution.at) : '';
    row.getCell(9).value = e.resolution?.rationale ?? '';
    row.getCell(10).value = visible && e.resolution?.selectedValue !== undefined && e.resolution?.selectedValue !== null ? String(e.resolution.selectedValue) : '';
    row.getCell(11).value = e.resolution?.source ?? '';
    row.getCell(12).value = visible ? e.citations.map((c) => citeLabel(c, keys)).join('; ') : '';
    const sev = row.getCell(2);
    if (e.status === 'open' && (e.severity === 'critical' || e.severity === 'high')) sev.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: C.bad } };
  });
  exc.columns = [{ width: 34 }, { width: 10 }, { width: 24 }, { width: 50 }, { width: 80 }, { width: 10 }, { width: 18 }, { width: 18 }, { width: 40 }, { width: 16 }, { width: 24 }, { width: 30 }];
  exc.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: excCols.length } };

  // ------------------------------------------------------------------ Sources
  title(src, 'Source register', 'Every value in this workbook cites one of these documents by key (S1, S2, ...)');
  const srcCols = ['Key', 'Document ID', 'Document', 'File name', 'Type', 'Version', 'Version date', 'Owner', 'Confidentiality', 'Hierarchy rank', 'SHA-256', 'Size (bytes)', 'Pages', 'OCR pages', 'Ingested at', 'Ingested by', 'Retrieved at', 'Data as of', 'URL', 'Approval', 'Notes'];
  headerRow(src, 4, srcCols);
  result.docs.forEach((d, i) => {
    const row = src.getRow(5 + i);
    const visible = canSee(role, d.confidentiality);
    const vals: ExcelJS.CellValue[] = [
      keys.get(d.docId) ?? '',
      d.docId,
      visible ? d.title : `Document withheld ${maskText(d.confidentiality)}`,
      visible ? d.fileName : '',
      DOC_TYPE_LABELS[d.docType],
      d.versionLabel,
      d.versionDate ? fmtDate(d.versionDate) : '',
      visible ? d.sourceOwner : '',
      d.confidentiality,
      d.hierarchyRank,
      d.checksumSha256,
      d.sizeBytes,
      d.pageCount || null,
      d.ocrPages.join(', ') + (d.cloudOcrPages?.length ? ` (by cloud OCR: ${d.cloudOcrPages.join(', ')})` : ''),
      fmtDateTime(d.ingestedAt),
      d.ingestedBy,
      d.retrievedAt ? fmtDateTime(d.retrievedAt) : '',
      d.dataAsOf ? fmtDateTime(d.dataAsOf) : '',
      d.sourceUrl ?? '',
      d.approvalStatus ? `${d.approvalStatus}${d.approvedBy ? ` by ${d.approvedBy}` : ''}${d.approvedAt ? `, ${fmtDateTime(d.approvedAt)}` : ''}` : '',
      [...(d.notes ?? []), ...(result.data.docNotes[d.docId] ?? [])].join('; '),
    ];
    vals.forEach((v, j) => (row.getCell(j + 1).value = v));
  });
  src.columns = [{ width: 6 }, { width: 26 }, { width: 50 }, { width: 40 }, { width: 22 }, { width: 12 }, { width: 13 }, { width: 30 }, { width: 14 }, { width: 9 }, { width: 66 }, { width: 12 }, { width: 7 }, { width: 10 }, { width: 18 }, { width: 12 }, { width: 18 }, { width: 18 }, { width: 40 }, { width: 30 }, { width: 80 }];

  // ------------------------------------------------------------------ Tables
  title(tabs, 'Extracted tables', 'Tables as read from the sources, with their citation');
  let tr = 4;
  for (const f of fieldsSorted) {
    if (f.unit !== 'TABLE' || !f.value || typeof f.value !== 'object' || Array.isArray(f.value)) continue;
    const t = f.value as TableValue;
    const lvl = idx.field(f.id);
    tabs.getCell(tr, 1).value = `${f.label} (${f.id})`;
    tabs.getCell(tr, 1).font = { bold: true };
    tabs.getCell(tr + 1, 1).value = f.primary ? `Source: ${citeLabel(f.primary.citation, keys)} ${f.primary.citation.locator ?? ''}`.trim() : '';
    tabs.getCell(tr + 1, 1).font = { italic: true, color: { argb: C.muted } };
    if (!canSee(role, lvl)) {
      tabs.getCell(tr + 2, 1).value = maskText(lvl);
      tr += 4;
      continue;
    }
    headerRow(tabs, tr + 2, t.columns);
    t.rows.forEach((rw, i) => rw.forEach((v, j) => (tabs.getCell(tr + 3 + i, j + 1).value = v as ExcelJS.CellValue)));
    tr += 3 + t.rows.length + 2;
  }
  tabs.columns = [{ width: 46 }, { width: 50 }, { width: 18 }, { width: 18 }, { width: 18 }, { width: 18 }, { width: 18 }];

  // ------------------------------------------------------------------ Audit
  title(aud, 'Audit trail', 'Append-only event log of the case; the full export with hashes is the audit JSON');
  const audCols = ['Seq', 'Event ID', 'Time', 'Type', 'By', 'Role', 'Target', 'Before', 'After', 'Reason', 'Source', 'Case version'];
  headerRow(aud, 4, audCols);
  const show = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v).slice(0, 300) : String(v));
  const events = eventsOf(result).map((x) => maskEvent(x, idx, role));
  events.forEach((e, i) => {
    const row = aud.getRow(5 + i);
    const vals: ExcelJS.CellValue[] = [e.seq, e.id, fmtDateTime(e.at), e.type, e.actor.name, e.actor.role, e.target ? `${e.target.kind}: ${e.target.id}` : '', show(e.before), show(e.after), e.reason ?? '', e.source ?? '', e.version];
    vals.forEach((v, j) => (row.getCell(j + 1).value = v));
  });
  aud.columns = [{ width: 6 }, { width: 28 }, { width: 18 }, { width: 20 }, { width: 18 }, { width: 10 }, { width: 34 }, { width: 30 }, { width: 30 }, { width: 60 }, { width: 30 }, { width: 10 }];

  // ------------------------------------------------------------------ Cover (last: it links to the others)
  title(cover, `IPO Working: ${issuer}`, result.note.subtitle);
  const s = result.stats;
  const coverRows: [string, ExcelJS.CellValue][] = [
    ['Case', `${result.data.caseId}, version ${result.version}`],
    ['Appraisal as of', `${fmtDate(p.appraisalDate)} (data after 23:59 IST set aside)`],
    ['Template', `${result.note.template.name} v${result.note.template.version}`],
    ['Policy outcome (indicative)', polVisible ? result.policy.summary.indicativeOutcome : maskText('CONFIDENTIAL')],
    ['Open exceptions', `${s.exceptionsOpen} (critical ${s.exceptionsBySeverity.critical ?? 0}, high ${s.exceptionsBySeverity.high ?? 0}, medium ${s.exceptionsBySeverity.medium ?? 0}, low ${s.exceptionsBySeverity.low ?? 0})`],
    ['Mandatory fields with a value', `${s.mandatoryCoveragePct.toFixed(1)}%`],
    ['Values traceable to a source', `${s.traceabilityPct.toFixed(1)}%`],
    ['Live formulas agreeing with the engine', { formula: `COUNTIF(Calculations!G5:G${calcLast},"OK")`, result: metrics.filter((m) => m.status === 'ok' && canSee(role, idx.metric(m.id)) && formulaFor(m)).length }],
    ['Live formulas disagreeing (should be 0)', { formula: `COUNTIF(Calculations!G5:G${calcLast},"CHECK")`, result: 0 }],
    ['Reported KPIs within rounding', `${s.reportedWithin} of ${s.reportedChecked}`],
    ['Cross-checks passed', `${s.crossChecksPassed} of ${s.crossChecksRun}`],
    ['Generated', `${fmtDateTime(generatedAt)} by ${user.name} (${ROLE_LABELS[user.role]}), VeriIPO engine ${result.engineVersion}`],
    ['Classification', classification],
  ];
  coverRows.forEach(([k, v], i) => {
    cover.getCell(4 + i, 1).value = k;
    cover.getCell(4 + i, 1).font = { bold: true };
    cover.getCell(4 + i, 2).value = v;
    cover.getCell(4 + i, 2).alignment = { wrapText: true, vertical: 'top' };
  });
  const k0 = 4 + coverRows.length + 2;
  cover.getCell(k0, 1).value = 'Colour key';
  cover.getCell(k0, 1).font = { bold: true };
  const key: [string, string][] = [
    ['Blue figures', 'Extracted from a cited source (Inputs sheet)'],
    ['Purple figures', 'Selected, corrected or entered by a named reviewer'],
    ['Black figures', 'Live formulas (Calculations, Financials, Policy)'],
    ['Red fill', 'Breach, conflict or missing critical item'],
    ['Amber fill', 'Low confidence, conditional or needs review'],
  ];
  key.forEach(([a, b], i) => {
    cover.getCell(k0 + 1 + i, 1).value = a;
    cover.getCell(k0 + 1 + i, 2).value = b;
  });
  cover.getCell(k0 + 1, 1).font = { color: { argb: C.input }, bold: true };
  cover.getCell(k0 + 2, 1).font = { color: { argb: 'FF5B2C83' }, bold: true };
  cover.getCell(k0 + 4, 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: C.bad } };
  cover.getCell(k0 + 5, 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: C.warn } };
  const d0 = k0 + 8;
  for (const [i, line] of result.note.disclaimer.entries()) {
    cover.getCell(d0 + i, 1).value = line;
    cover.getCell(d0 + i, 1).font = { italic: true, color: { argb: C.muted } };
  }
  cover.columns = [{ width: 40 }, { width: 110 }];

  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf as ArrayBuffer);
}

function eventsOf(result: CaseResult) {
  return [...result.events].sort((a, b) => a.seq - b.seq);
}

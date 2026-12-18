// Deterministic calculations. Every metric records its formula, its inputs (with the source
// citation of each field), unit, period and the unrounded value. Guards:
//   - missing-input / input-unresolved (an input is missing or still in conflict)
//   - div-by-zero / negative-denominator (where a negative base makes the ratio meaningless)
//   - non-comparable-period (e.g. a 3-month period against a 12-month period)
// Where the issuer reports the same metric (KPI table, basis for offer price, price band
// advertisement), the reported value is compared with the computed one within the precision
// both are disclosed to.

import type { CaseParameters, Citation, FieldRecord, MetricInput, MetricRecord, MetricStatus, Unit } from '../types';
import { fmtValue, type CasePeriods } from '../resolve/reconcile';
import { floorFigure } from '../resolve/crossChecks';
import { periodFromKey, periodName } from '../catalog/periods';
import { fieldLabel } from '../catalog/fields';
import { daysBetween } from '../util/dates';

type Category = MetricRecord['category'];

interface Spec {
  key: string;
  label: string;
  category: Category;
  unit: Unit;
  period: string | null;
  formula: string;
  inputs: MetricInput[];
  fn: (v: number[]) => number;
  /** the same formula for a spreadsheet: {i} is input i, {*} all inputs, {p:name} a case parameter */
  xl?: string;
  /** indexes of inputs that are denominators */
  den?: number[];
  /** a negative denominator makes the metric meaningless (P/E on a loss, return on negative equity) */
  negDenMeaningless?: boolean;
  reported?: string; // field id of the reported figure
  /** the reported figure uses a different definition: show it, do not test it */
  reportedDefinitionDiffers?: string;
  nonComparable?: string | null;
  notes?: string[];
}

export interface MetricsOutput {
  metrics: Record<string, MetricRecord>;
  uncertainty: Record<string, number>;
}

const OK_FIELD = new Set(['validated', 'single-source', 'low-confidence', 'reviewer-corrected', 'reviewer-resolved', 'analyst-input']);

/** A difference or an allowance, in the unit of the figure it belongs to. */
function fmtGap(x: number, unit: Unit): string {
  const n = (v: number) => Number(v.toPrecision(3)).toLocaleString('en-IN', { maximumFractionDigits: 6 });
  if (unit === 'INR') return `₹${n(x / 1e7)} cr`;
  if (unit === 'PCT') return `${n(x)} percentage points`;
  if (unit === 'TIMES') return `${n(x)}x`;
  if (unit === 'INR_PER_SHARE') return `₹${n(x)}`;
  return n(x);
}

export function computeMetrics(fields: Record<string, FieldRecord>, periods: CasePeriods, params: CaseParameters): MetricsOutput {
  const metrics: Record<string, MetricRecord> = {};
  const unc: Record<string, number> = {};
  const prec: Record<string, number> = {};

  const fi = (id: string, label?: string): MetricInput => {
    const r = fields[id];
    const ok = r && OK_FIELD.has(r.status) && typeof r.value === 'number';
    if (r && ok) prec[`f:${id}`] = r.override ? 0 : r.primary?.precision ?? 0;
    return {
      ref: id,
      label: label ?? (r ? `${r.label}${r.period ? ` (${periodName(r.period)})` : ''}` : fieldLabel(id)),
      value: ok ? (r.value as number) : null,
      unit: r?.unit ?? 'TEXT',
      period: r?.period ?? null,
      kind: 'field',
      status: r ? r.status : 'missing',
      citation: r?.primary?.citation ?? (r?.override ? ({ docId: 'review', fileName: 'Reviewer input', docType: 'OTHER', page: null, excerpt: r.override.source ?? r.override.reason } as Citation) : null),
    };
  };
  // Like fi(), but uses the floor-price figure when a share count depends on the offer price.
  const ff = (id: string, label?: string): MetricInput => {
    const inp = fi(id, label);
    const r = fields[id];
    if (inp.value !== null && r) inp.value = floorFigure(r, inp.value);
    return inp;
  };
  const mi = (id: string, label?: string): MetricInput => {
    const m = metrics[id];
    const ok = m && m.status === 'ok' && m.value !== null;
    return {
      ref: `metric:${id}`,
      label: label ?? (m ? `${m.label}${m.period ? ` (${periodName(m.period)})` : ''}` : id),
      value: ok ? m.value : null,
      unit: m?.unit ?? 'TEXT',
      period: m?.period ?? null,
      kind: 'metric',
      status: !m ? 'missing' : m.status === 'ok' ? 'ok' : m.status === 'input-unresolved' ? 'conflict' : m.status === 'not-applicable' ? 'not-applicable' : 'missing',
      citation: null,
    };
  };
  const pi = (ref: string, label: string, value: number | null, unit: Unit): MetricInput => ({ ref: `param:${ref}`, label, value, unit, period: null, kind: 'parameter', status: value === null ? 'missing' : 'ok', citation: null });

  const inputPrec = (inp: MetricInput): number => {
    if (inp.kind === 'field') return prec[`f:${inp.ref}`] ?? 0;
    if (inp.kind === 'metric') return 2 * (unc[inp.ref.replace(/^metric:/, '')] ?? 0);
    return 0;
  };

  const run = (s: Spec): MetricRecord => {
    const id = s.period ? `${s.key}@${s.period}` : s.key;
    const messages = [...(s.notes ?? [])];
    let status: MetricStatus = 'ok';
    let value: number | null = null;
    if (s.nonComparable) {
      status = 'non-comparable-period';
      messages.push(s.nonComparable);
    } else {
      const na = s.inputs.filter((i) => i.status === 'not-applicable');
      const conflict = s.inputs.filter((i) => i.status === 'conflict');
      const missing = s.inputs.filter((i) => i.value === null && i.status !== 'conflict' && i.status !== 'not-applicable');
      if (na.length) {
        status = 'not-applicable';
        messages.push(`Not applicable: ${na.map((i) => i.label).join(', ')}`);
      } else if (conflict.length) {
        status = 'input-unresolved';
        messages.push(`Held until resolved: ${conflict.map((i) => i.label).join(', ')} ${conflict.length > 1 ? 'are' : 'is'} in conflict`);
      } else if (missing.length) {
        status = 'missing-input';
        messages.push(`Missing input: ${missing.map((i) => i.label).join(', ')}`);
      } else {
        for (const d of s.den ?? []) {
          const v = s.inputs[d].value as number;
          if (v === 0) {
            status = 'div-by-zero';
            messages.push(`${s.inputs[d].label} is zero, so the ratio cannot be worked out`);
          } else if (v < 0 && s.negDenMeaningless) {
            status = 'negative-denominator';
            messages.push(`${s.inputs[d].label} is negative (${fmtValue(v, s.inputs[d].unit)}), so the ratio is not meaningful`);
          }
        }
      }
    }
    if (status === 'ok') {
      const vals = s.inputs.map((i) => i.value as number);
      value = s.fn(vals);
      if (!Number.isFinite(value)) {
        status = 'div-by-zero';
        value = null;
        messages.push('Result is not a finite number');
      } else {
        // worst-case effect of rounding in the inputs (half a unit of each input's last digit)
        let u = 0;
        vals.forEach((v, i) => {
          const p = inputPrec(s.inputs[i]);
          if (!p) return;
          const up = [...vals];
          up[i] = v + p / 2;
          const dn = [...vals];
          dn[i] = v - p / 2;
          const a = s.fn(up);
          const b = s.fn(dn);
          if (Number.isFinite(a) && Number.isFinite(b)) u += Math.max(Math.abs(a - value!), Math.abs(b - value!));
        });
        unc[id] = u;
      }
    }
    let reported: MetricRecord['reported'] = null;
    if (s.reported) {
      const r = fields[s.reported];
      if (r && OK_FIELD.has(r.status) && typeof r.value === 'number' && r.primary) {
        const rp = r.primary.precision ?? 0;
        const diff = value === null ? 0 : value - (r.value as number);
        const tol = (unc[id] ?? 0) + rp / 2 + 1e-9 * Math.max(1, Math.abs(r.value as number));
        const within = value !== null && !s.reportedDefinitionDiffers && Math.abs(diff) <= tol;
        reported = { value: r.value as number, citation: r.primary.citation, difference: diff, withinTolerance: within };
        if (s.reportedDefinitionDiffers) messages.push(`Reported figure shown for reference: ${s.reportedDefinitionDiffers}`);
        else if (value !== null && !within) {
          messages.push(`Differs from the reported figure by ${fmtGap(Math.abs(diff), s.unit)}; rounding in the inputs explains up to ${fmtGap(tol, s.unit)}`);
          // A total printed without one of its parts: where the formula is a plain sum and the
          // reported figure is exactly one of the parts, say which, and what was left out of it.
          if (/^\{\d\}(?:\+\{\d\})+$/.test(s.xl ?? '')) {
            const alone = s.inputs.filter((inp) => Math.abs((inp.value as number) - (r.value as number)) <= inputPrec(inp) / 2 + rp / 2 + 1e-9 * Math.max(1, Math.abs(r.value as number)));
            if (alone.length === 1) {
              const rest = s.inputs.filter((inp) => inp !== alone[0]);
              messages.push(`The reported figure equals ${alone[0].label} alone: ${rest.map((inp) => `${inp.label}, ${fmtValue(inp.value, inp.unit)}`).join(' and ')}, ${rest.length > 1 ? 'are' : 'is'} not in it`);
            }
          }
        }
      }
    }
    const rec: MetricRecord = { id, key: s.key, label: s.label, category: s.category, period: s.period, value, unit: s.unit, formula: s.formula, xl: s.xl ?? null, inputs: s.inputs, status, messages, reported };
    metrics[id] = rec;
    return rec;
  };

  const F = (k: string, P: string | null) => (P ? `${k}@${P}` : k);
  const allPeriods = [...periods.annual, ...periods.stub];
  const days = (P: string) => {
    const p = periodFromKey(P);
    if (!p) return 365;
    const y = +p.endDate.slice(0, 4);
    const start = p.kind === 'FY' ? `${y - 1}-04-01` : (() => {
      const d = new Date(Date.UTC(y, +p.endDate.slice(5, 7) - p.months, 1));
      return d.toISOString().slice(0, 10);
    })();
    return daysBetween(`${start}T00:00:00+05:30`, `${p.endDate}T00:00:00+05:30`) + 1;
  };
  const prevBalance = (P: string): string | null => {
    const p = periodFromKey(P);
    if (!p) return null;
    if (p.kind === 'FY') return `FY${+P.slice(2) - 1}`;
    // the balance before a stub period is the closing balance of the preceding year end
    const y = +p.endDate.slice(0, 4);
    const m = +p.endDate.slice(5, 7);
    return m - p.months <= 3 ? `FY${y}` : null;
  };
  const priorComparable = (P: string): string | null => {
    const p = periodFromKey(P);
    if (!p) return null;
    if (p.kind === 'FY') return `FY${+P.slice(2) - 1}`;
    return `${p.months}M${+p.endDate.slice(0, 4) - 1}-${p.endDate.slice(5, 7)}`;
  };

  // ------------------------------------------------------------- profitability, per period
  for (const P of allPeriods) {
    const stub = periodFromKey(P);
    const stubNote = stub?.kind === 'STUB' ? [`${stub.months}-month figure, not annualised`] : [];
    run({
      key: 'ebitda', label: 'EBITDA', category: 'profitability', unit: 'INR', period: P,
      formula: 'Profit before exceptional items and tax + Finance costs + Depreciation and amortisation - Other income',
      inputs: [fi(F('fin.pbtPreExceptional', P)), fi(F('fin.financeCost', P)), fi(F('fin.depreciation', P)), fi(F('fin.otherIncome', P))],
      fn: ([a, b, c, d]) => a + b + c - d, xl: '{0}+{1}+{2}-{3}', reported: F('kpi.ebitda', P), notes: stubNote,
    });
    run({
      key: 'ebitdaMargin', label: 'EBITDA margin', category: 'profitability', unit: 'PCT', period: P,
      formula: 'EBITDA / Revenue from operations x 100',
      inputs: [mi(F('ebitda', P)), fi(F('fin.revenue', P))], den: [1], fn: ([a, b]) => (a / b) * 100, xl: '({0}/{1})*100', reported: F('kpi.ebitdaMargin', P),
    });
    run({
      key: 'patMargin', label: 'PAT margin', category: 'profitability', unit: 'PCT', period: P,
      formula: 'Restated profit after tax / Total income x 100',
      inputs: [fi(F('fin.pat', P)), fi(F('fin.totalIncome', P))], den: [1], fn: ([a, b]) => (a / b) * 100, xl: '({0}/{1})*100', reported: F('kpi.patMargin', P),
    });
    run({
      key: 'grossProfit', label: 'Gross profit', category: 'profitability', unit: 'INR', period: P,
      formula: 'Revenue from operations - (Cost of materials consumed + Changes in inventories)',
      inputs: [fi(F('fin.revenue', P)), fi(F('fin.materialCost', P)), fi(F('fin.inventoryChange', P))], fn: ([a, b, c]) => a - (b + c), xl: '{0}-({1}+{2})', reported: F('kpi.grossProfit', P),
    });
    run({
      key: 'grossMargin', label: 'Gross margin', category: 'profitability', unit: 'PCT', period: P,
      formula: 'Gross profit / Revenue from operations x 100',
      inputs: [mi(F('grossProfit', P)), fi(F('fin.revenue', P))], den: [1], fn: ([a, b]) => (a / b) * 100, xl: '({0}/{1})*100', reported: F('kpi.grossMargin', P),
    });
    run({
      key: 'ebit', label: 'EBIT', category: 'profitability', unit: 'INR', period: P,
      formula: 'EBITDA - Depreciation and amortisation',
      inputs: [mi(F('ebitda', P)), fi(F('fin.depreciation', P))], fn: ([a, b]) => a - b, xl: '{0}-{1}',
    });
    const ltId = F('fin.ltBorrowings', P);
    const stId = F('fin.stBorrowings', P);
    const tbId = F('fin.totalBorrowings', P);
    if (fields[ltId]?.status === 'not-applicable' && fields[stId]?.status === 'not-applicable' && typeof fields[tbId]?.value === 'number') {
      run({
        key: 'totalDebt', label: 'Total borrowings', category: 'leverage', unit: 'INR', period: P,
        formula: 'Total borrowings (Schedule III Division III sum of Debt securities, Borrowings other than debt securities, Subordinated liabilities & Deposits)',
        inputs: [fi(tbId)], fn: ([a]) => a, xl: '{0}', reported: tbId,
      });
    } else {
      run({
        key: 'totalDebt', label: 'Total borrowings', category: 'leverage', unit: 'INR', period: P,
        formula: 'Long-term borrowings + Short-term borrowings',
        inputs: [fi(ltId), fi(stId)], fn: ([a, b]) => a + b, xl: '{0}+{1}', reported: tbId,
      });
    }
    run({
      key: 'capitalEmployed', label: 'Capital employed', category: 'returns', unit: 'INR', period: P,
      formula: 'Total equity - Intangible assets - Capital work-in-progress + Long-term and short-term borrowings + Deferred tax liability',
      inputs: [fi(F('fin.totalEquity', P)), fi(F('fin.intangibles', P)), fi(F('fin.cwip', P)), mi(F('totalDebt', P)), fi(F('fin.deferredTaxLiab', P))],
      fn: ([e, i, c, d, t]) => e - i - c + d + t, xl: '{0}-{1}-{2}+{3}+{4}',
    });
    run({
      key: 'roce', label: 'Return on capital employed', category: 'returns', unit: 'PCT', period: P,
      formula: 'EBIT / Capital employed x 100', inputs: [mi(F('ebit', P)), mi(F('capitalEmployed', P))], den: [1], negDenMeaningless: true,
      fn: ([a, b]) => (a / b) * 100, xl: '({0}/{1})*100', reported: F('kpi.roce', P), notes: stubNote,
    });
    const prevP = prevBalance(P);
    run({
      key: 'avgEquity', label: 'Average total equity', category: 'returns', unit: 'INR', period: P,
      formula: '(Total equity at the end of the period + Total equity at the end of the previous period) / 2',
      inputs: [fi(F('fin.totalEquity', P)), fi(F('fin.totalEquity', prevP), prevP ? `Total equity (${prevP})` : 'Opening total equity')],
      fn: ([a, b]) => (a + b) / 2, xl: '({0}+{1})/2',
      notes: prevP && !periods.annual.includes(prevP) ? [`Opening equity (${prevP}) is not in the offer document's restated statements`] : [],
    });
    run({
      key: 'roe', label: 'Return on equity', category: 'returns', unit: 'PCT', period: P,
      formula: 'Restated profit after tax / Average total equity x 100',
      inputs: [fi(F('fin.pat', P)), mi(F('avgEquity', P))], den: [1], negDenMeaningless: true,
      fn: ([a, b]) => (a / b) * 100, xl: '({0}/{1})*100', reported: F('kpi.roe', P), notes: stubNote,
    });
    run({
      key: 'debtEquity', label: 'Debt to equity', category: 'leverage', unit: 'TIMES', period: P,
      formula: 'Total borrowings / Total equity', inputs: [mi(F('totalDebt', P)), fi(F('fin.totalEquity', P))], den: [1], negDenMeaningless: true, fn: ([a, b]) => a / b, xl: '{0}/{1}',
    });
    run({
      key: 'netDebt', label: 'Net debt', category: 'leverage', unit: 'INR', period: P,
      formula: 'Total borrowings - Cash and cash equivalents - Other bank balances',
      inputs: [mi(F('totalDebt', P)), fi(F('fin.cash', P)), fi(F('fin.otherBankBalances', P))], fn: ([a, b, c]) => a - b - c, xl: '{0}-{1}-{2}',
    });
    run({
      key: 'interestCoverage', label: 'Interest coverage', category: 'leverage', unit: 'TIMES', period: P,
      formula: 'EBIT / Finance costs', inputs: [mi(F('ebit', P)), fi(F('fin.financeCost', P))], den: [1], fn: ([a, b]) => a / b, xl: '{0}/{1}',
    });
    run({
      key: 'currentRatio', label: 'Current ratio', category: 'liquidity', unit: 'TIMES', period: P,
      formula: 'Current assets / Current liabilities', inputs: [fi(F('fin.currentAssets', P)), fi(F('fin.currentLiabilities', P))], den: [1], fn: ([a, b]) => a / b, xl: '{0}/{1}',
    });
    run({
      key: 'fixedAssetTurnover', label: 'Fixed asset turnover', category: 'efficiency', unit: 'TIMES', period: P,
      formula: 'Revenue from operations / Property, plant and equipment', inputs: [fi(F('fin.revenue', P)), fi(F('fin.ppe', P))], den: [1], fn: ([a, b]) => a / b, xl: '{0}/{1}',
      reported: F('kpi.fixedAssetTurnover', P), notes: stubNote,
    });
    const d = days(P);
    run({
      key: 'cogs', label: 'Cost of goods sold', category: 'efficiency', unit: 'INR', period: P,
      formula: 'Cost of materials consumed + Changes in inventories', inputs: [fi(F('fin.materialCost', P)), fi(F('fin.inventoryChange', P))], fn: ([a, b]) => a + b, xl: '{0}+{1}',
    });
    run({
      key: 'receivableDays', label: 'Trade receivable days (closing)', category: 'efficiency', unit: 'DAYS', period: P,
      formula: `Trade receivables / Revenue from operations x ${d} days`, inputs: [fi(F('fin.tradeReceivables', P)), fi(F('fin.revenue', P))], den: [1], fn: ([a, b]) => (a / b) * d, xl: `({0}/{1})*${d}`,
    });
    run({
      key: 'inventoryDays', label: 'Inventory days (closing)', category: 'efficiency', unit: 'DAYS', period: P,
      formula: `Inventories / Cost of goods sold x ${d} days`, inputs: [fi(F('fin.inventories', P)), mi(F('cogs', P))], den: [1], negDenMeaningless: true, fn: ([a, b]) => (a / b) * d, xl: `({0}/{1})*${d}`,
    });
    run({
      key: 'payableDays', label: 'Trade payable days (closing)', category: 'efficiency', unit: 'DAYS', period: P,
      formula: `Trade payables / Cost of goods sold x ${d} days`, inputs: [fi(F('fin.tradePayables', P)), mi(F('cogs', P))], den: [1], negDenMeaningless: true, fn: ([a, b]) => (a / b) * d, xl: `({0}/{1})*${d}`,
    });
    run({
      key: 'workingCapitalDays', label: 'Working capital days (closing)', category: 'efficiency', unit: 'DAYS', period: P,
      formula: 'Inventory days + Trade receivable days - Trade payable days, on closing balances',
      inputs: [mi(F('inventoryDays', P)), mi(F('receivableDays', P)), mi(F('payableDays', P))], fn: ([a, b, c]) => a + b - c, xl: '{0}+{1}-{2}',
      reported: F('kpi.workingCapitalDays', P), reportedDefinitionDiffers: 'the issuer uses average balances, this calculation uses closing balances',
    });
    run({
      key: 'fcf', label: 'Free cash flow', category: 'liquidity', unit: 'INR', period: P,
      formula: 'Net cash from operating activities + Capital expenditure (cash outflow, negative)', inputs: [fi(F('fin.cfo', P)), fi(F('fin.capex', P))], fn: ([a, b]) => a + b, xl: '{0}+{1}',
    });
    run({
      key: 'cashConversion', label: 'Operating cash flow to EBITDA', category: 'liquidity', unit: 'PCT', period: P,
      formula: 'Net cash from operating activities / EBITDA x 100', inputs: [fi(F('fin.cfo', P)), mi(F('ebitda', P))], den: [1], negDenMeaningless: true, fn: ([a, b]) => (a / b) * 100, xl: '({0}/{1})*100',
    });
    // growth against the same-length prior period
    const prior = priorComparable(P);
    const priorAvailable = !!prior && (periods.annual.includes(prior) || periods.stub.includes(prior));
    const isStub = periodFromKey(P)?.kind === 'STUB';
    for (const [key, label, field, rep] of [
      ['revenueGrowth', 'Revenue growth', 'fin.revenue', 'kpi.revenueGrowth'],
      ['patGrowth', 'PAT growth', 'fin.pat', null],
    ] as const) {
      const nonComparable = isStub && !priorAvailable
        ? `The same period a year earlier (${periodName(prior)}) is not disclosed, and ${periods.latestAnnual ?? 'the last year'} covers 12 months, so it cannot be compared with a ${periodFromKey(P)?.months}-month period`
        : null;
      run({
        key, label, category: 'growth', unit: 'PCT', period: P,
        formula: `${label.replace(' growth', '')} (${periodName(P)}) / ${label.replace(' growth', '')} (${periodName(prior)}) - 1, x 100`,
        inputs: nonComparable ? [] : [fi(F(field, P)), fi(F(field, prior))], den: [1], negDenMeaningless: true,
        fn: ([a, b]) => (a / b - 1) * 100, xl: '({0}/{1}-1)*100', reported: rep ? F(rep, P) : undefined, nonComparable,
      });
    }
  }
  if (periods.annual.length >= 2) {
    const a = periods.annual[0];
    const b = periods.annual[periods.annual.length - 1];
    const n = +b.slice(2) - +a.slice(2);
    run({
      key: 'revenueCagr', label: `Revenue CAGR (${a} to ${b})`, category: 'growth', unit: 'PCT', period: null,
      formula: `(Revenue ${b} / Revenue ${a}) ^ (1/${n}) - 1, x 100`, inputs: [fi(F('fin.revenue', b)), fi(F('fin.revenue', a))], den: [1], negDenMeaningless: true,
      fn: ([x, y]) => (Math.pow(x / y, 1 / n) - 1) * 100, xl: `(POWER({0}/{1},1/${n})-1)*100`,
    });
    run({
      key: 'patCagr', label: `PAT CAGR (${a} to ${b})`, category: 'growth', unit: 'PCT', period: null,
      formula: `(PAT ${b} / PAT ${a}) ^ (1/${n}) - 1, x 100`, inputs: [fi(F('fin.pat', b)), fi(F('fin.pat', a))], den: [1], negDenMeaningless: true,
      fn: ([x, y]) => (Math.pow(x / y, 1 / n) - 1) * 100, xl: `(POWER({0}/{1},1/${n})-1)*100`,
    });
  }

  // ------------------------------------------------------------- issue and valuation
  const L = periods.latestAnnual;
  run({ key: 'mcapAtCap', label: 'Post-issue market capitalisation at cap', category: 'valuation', unit: 'INR', period: null, formula: 'Post-issue equity shares x Cap price', inputs: [fi('cap.postIssueShares'), fi('issue.priceBandHigh')], fn: ([a, b]) => a * b, xl: '{0}*{1}', reported: 'val.mcapAtCap' });
  run({ key: 'mcapAtFloor', label: 'Post-issue market capitalisation at floor', category: 'valuation', unit: 'INR', period: null, formula: 'Post-issue equity shares (at floor) x Floor price', inputs: [ff('cap.postIssueShares', 'Post-issue equity shares (at floor)'), fi('issue.priceBandLow')], fn: ([a, b]) => a * b, xl: '{0}*{1}', reported: 'val.mcapAtFloor' });
  if (L) {
    run({ key: 'peAtCap', label: `P/E at cap (diluted EPS ${L})`, category: 'valuation', unit: 'TIMES', period: null, formula: `Cap price / Diluted EPS (${L})`, inputs: [fi('issue.priceBandHigh'), fi(F('fin.epsDiluted', L))], den: [1], negDenMeaningless: true, fn: ([a, b]) => a / b, xl: '{0}/{1}', reported: 'val.peAtCap' });
    run({ key: 'peAtFloor', label: `P/E at floor (diluted EPS ${L})`, category: 'valuation', unit: 'TIMES', period: null, formula: `Floor price / Diluted EPS (${L})`, inputs: [fi('issue.priceBandLow'), fi(F('fin.epsDiluted', L))], den: [1], negDenMeaningless: true, fn: ([a, b]) => a / b, xl: '{0}/{1}', reported: 'val.peAtFloor' });
    run({ key: 'pbAtCap', label: `P/B at cap (equity ${L})`, category: 'valuation', unit: 'TIMES', period: null, formula: `Market capitalisation at cap / Total equity (${L})`, inputs: [mi('mcapAtCap'), fi(F('fin.totalEquity', L))], den: [1], negDenMeaningless: true, fn: ([a, b]) => a / b, xl: '{0}/{1}' });
    run({ key: 'psAtCap', label: `Price to sales at cap (${L})`, category: 'valuation', unit: 'TIMES', period: null, formula: `Market capitalisation at cap / Revenue from operations (${L})`, inputs: [mi('mcapAtCap'), fi(F('fin.revenue', L))], den: [1], fn: ([a, b]) => a / b, xl: '{0}/{1}' });
    run({ key: 'evAtCap', label: `Enterprise value at cap (${L} balance sheet)`, category: 'valuation', unit: 'INR', period: null, formula: `Market capitalisation at cap + Net debt (${L})`, inputs: [mi('mcapAtCap'), mi(F('netDebt', L))], fn: ([a, b]) => a + b, xl: '{0}+{1}' });
    run({ key: 'evEbitdaAtCap', label: `EV / EBITDA at cap (${L})`, category: 'valuation', unit: 'TIMES', period: null, formula: `Enterprise value at cap / EBITDA (${L})`, inputs: [mi('evAtCap'), mi(F('ebitda', L))], den: [1], negDenMeaningless: true, fn: ([a, b]) => a / b, xl: '{0}/{1}' });
  }
  // peer average P/E recomputed from the peer table (evidence for reviewers)
  const peers = fields['val.peers'];
  const peerTable = peers && peers.value && typeof peers.value === 'object' && !Array.isArray(peers.value) ? (peers.value as { columns: string[]; rows: (string | number | null)[][] }) : null;
  if (peerTable) {
    const peCol = peerTable.columns.findIndex((c) => /P\/E/i.test(c));
    const rows = peerTable.rows.filter((r) => !/issuer|this company/i.test(String(r[0])) && typeof r[peCol] === 'number');
    const inputs: MetricInput[] = rows.map((r) => ({ ref: 'val.peers', label: `P/E of ${r[0]}`, value: r[peCol] as number, unit: 'TIMES', period: null, kind: 'field', status: peers.status, citation: peers.primary?.citation ?? null }));
    rows.forEach(() => (prec[`f:val.peers`] = 0.01));
    if (inputs.length)
      run({ key: 'peerPeAvgComputed', label: 'Peer average P/E (recomputed from the peer table)', category: 'valuation', unit: 'TIMES', period: null, formula: `Average of ${inputs.length} listed peers' P/E in the basis for offer price table`, inputs, fn: (v) => v.reduce((a, b) => a + b, 0) / v.length, xl: 'AVERAGE({*})', reported: 'val.peerPeAvg' });
  }
  run({ key: 'pePremiumToPeers', label: 'P/E at cap relative to peer average', category: 'valuation', unit: 'PCT', period: null, formula: '(P/E at cap / Peer average P/E - 1) x 100', inputs: [mi('peAtCap'), fi('val.peerPeAvg')], den: [1], negDenMeaningless: true, fn: ([a, b]) => (a / b - 1) * 100, xl: '({0}/{1}-1)*100' });

  // Where the document shows that no shares are reserved for employees, no employee discount
  // applies, and the size is the offer shares at the price.
  const empRes = fields['issue.employeeReservationShares'];
  const noEmployees = !!empRes && OK_FIELD.has(empRes.status) && empRes.value === 0;
  for (const [key, label, band, priceLabel, reported, atFloor] of [
    ['offerSizeAtCap', 'Offer size at cap', 'issue.priceBandHigh', 'Cap price', 'issue.sizeAtCap', false],
    ['offerSizeAtFloor', 'Offer size at floor', 'issue.priceBandLow', 'Floor price', 'issue.sizeAtFloor', true],
  ] as const) {
    const pick = atFloor ? ff : fi;
    run(
      noEmployees
        ? {
            key, label, category: 'issue', unit: 'INR', period: null,
            formula: `Offer shares${atFloor ? ' (at floor)' : ''} x ${priceLabel} (no employee reservation, so no employee discount)`,
            inputs: [pick('issue.totalOfferShares'), fi(band), pick('issue.employeeReservationShares')],
            fn: ([a, b]) => a * b, xl: '{0}*{1}', reported,
          }
        : {
            key, label, category: 'issue', unit: 'INR', period: null,
            formula: `Offer shares${atFloor ? ' (at floor)' : ''} x ${priceLabel} - Employee reservation shares${atFloor ? ' (at floor)' : ''} x Employee discount`,
            inputs: [pick('issue.totalOfferShares'), fi(band), pick('issue.employeeReservationShares'), fi('issue.employeeDiscount')],
            fn: ([a, b, c, d]) => a * b - c * d, xl: '{0}*{1}-{2}*{3}', reported,
          },
    );
  }
  run({ key: 'offerToPostIssue', label: 'Offer as % of post-issue shares', category: 'issue', unit: 'PCT', period: null, formula: 'Offer shares / Post-issue equity shares x 100', inputs: [fi('issue.totalOfferShares'), fi('cap.postIssueShares')], den: [1], fn: ([a, b]) => (a / b) * 100, xl: '({0}/{1})*100' });
  // Shares sold by the promoter group. Where the offer document leaves that count blank (an offer
  // for sale stated as an amount) and every selling shareholder it names is a promoter or a
  // promoter group member, the promoter group sells the whole offer for sale.
  const promoterOfs = fields['cap.promoterOfsShares'];
  const sellers = fields['issue.sellingShareholders'];
  const sellerRows = sellers && OK_FIELD.has(sellers.status) && sellers.value && typeof sellers.value === 'object' && !Array.isArray(sellers.value) ? (sellers.value as { rows: (string | number | null)[][] }).rows : [];
  const wholeOfs = !(promoterOfs && OK_FIELD.has(promoterOfs.status) && typeof promoterOfs.value === 'number') && sellerRows.length > 0 && sellerRows.every((r) => /^Promoter(?: group)?$/i.test(String(r[1])));
  run({
    key: 'promoterPostShares', label: 'Promoter group shares after the offer', category: 'issue', unit: 'SHARES', period: null,
    formula: wholeOfs ? 'Promoter group shares before the offer - Offer for sale shares (all sold by the promoter group)' : 'Promoter group shares before the offer - Shares offered by the promoter group',
    inputs: [fi('cap.promoterPreShares'), wholeOfs ? fi('issue.ofsShares', 'Offer for sale shares (every selling shareholder is a promoter or promoter group member)') : fi('cap.promoterOfsShares')],
    fn: ([a, b]) => a - b, xl: '{0}-{1}',
    notes: wholeOfs ? ['The offer document does not state how many shares the promoter group sells. Every selling shareholder it names is a promoter or promoter group member, so the whole offer for sale is taken as sold by the promoter group'] : undefined,
  });
  run({ key: 'promoterPostPct', label: 'Promoter group holding after the offer', category: 'issue', unit: 'PCT', period: null, formula: 'Promoter group shares after the offer / Post-issue equity shares x 100', inputs: [mi('promoterPostShares'), fi('cap.postIssueShares')], den: [1], fn: ([a, b]) => (a / b) * 100, xl: '({0}/{1})*100', reported: 'cap.promoterPostPct' });
  run({
    key: 'publicFloatPost', label: 'Post-issue free float (policy definition)', category: 'issue', unit: 'PCT', period: null,
    formula: '100 - (Promoter group shares after the offer + Employee trust shares) / Post-issue equity shares x 100',
    inputs: [mi('promoterPostShares'), fi('cap.nonPublicOtherShares'), fi('cap.postIssueShares')], den: [2], fn: ([a, b, c]) => 100 - ((a + b) / c) * 100, xl: '100-(({0}+{1})/{2})*100',
    notes: ['Employee trust holding assumed unchanged by the offer (trusts are not selling shareholders)'],
  });
  run({ key: 'anchorShareOfQib', label: 'Anchor portion of the QIB category', category: 'anchor', unit: 'PCT', period: null, formula: 'Anchor shares / (Anchor shares + QIB shares net of anchor) x 100', inputs: [fi('anchor.shares'), fi('issue.qibSharesExAnchor')], den: [], fn: ([a, b]) => (a / (a + b)) * 100, xl: '({0}/({0}+{1}))*100' });
  run({ key: 'anchorAmount', label: 'Anchor amount', category: 'anchor', unit: 'INR', period: null, formula: 'Anchor shares x Anchor price', inputs: [fi('anchor.shares'), fi('anchor.price')], fn: ([a, b]) => a * b, xl: '{0}*{1}', reported: 'anchor.amount' });
  run({ key: 'anchorMfPct', label: 'Domestic mutual fund share of the anchor book', category: 'anchor', unit: 'PCT', period: null, formula: 'Shares allocated to mutual funds / Anchor shares x 100', inputs: [fi('anchor.mfShares'), fi('anchor.shares')], den: [1], fn: ([a, b]) => (a / b) * 100, xl: '({0}/{1})*100', reported: 'anchor.mfPct' });
  run({ key: 'anchorInsurancePct', label: 'Insurer and pension fund share of the anchor book', category: 'anchor', unit: 'PCT', period: null, formula: 'Shares allocated to insurers and pension funds / Anchor shares x 100', inputs: [fi('anchor.insuranceShares'), fi('anchor.shares')], den: [1], fn: ([a, b]) => (a / b) * 100, xl: '({0}/{1})*100', reported: 'anchor.insurancePct' });

  // ------------------------------------------------------------- the bank's proposed investment
  // Parameter refs use the CaseParameters key, so the IPO Working links them to the Parameters sheet.
  // A blank bid or acquisition price in the workbook falls back to the cap or the final price.
  const cap = fields['issue.priceBandHigh'];
  const bidPriceInput = params.bidPrice !== null && params.bidPrice !== undefined ? pi('bidPrice', 'Bid price (case parameter)', params.bidPrice, 'INR_PER_SHARE') : fi('issue.priceBandHigh', 'Bid price = cap price');
  run({ key: 'bidPrice', label: 'Bid price', category: 'exposure', unit: 'INR_PER_SHARE', period: null, formula: params.bidPrice ? 'Case parameter' : 'Cap of the price band (QIB bids at the cap)', inputs: [bidPriceInput], fn: ([a]) => a, xl: bidPriceInput.kind === 'parameter' ? '{0}' : 'IF({p:bidPrice}>0,{p:bidPrice},{0})' });
  run({
    key: 'proposedShares', label: 'Proposed shares (whole lots)', category: 'exposure', unit: 'SHARES', period: null,
    formula: 'floor(Proposed amount / Bid price / Lot size) x Lot size',
    inputs: [pi('proposedAmountInr', 'Proposed investment amount (case parameter)', params.proposedAmountInr, 'INR'), mi('bidPrice'), fi('issue.lotSize')], den: [1, 2],
    fn: ([a, b, c]) => Math.floor(a / b / c) * c, xl: 'INT({0}/{1}/{2})*{2}',
  });
  run({ key: 'proposedInvestment', label: 'Proposed investment at the bid price', category: 'exposure', unit: 'INR', period: null, formula: 'Proposed shares x Bid price', inputs: [mi('proposedShares'), mi('bidPrice')], fn: ([a, b]) => a * b, xl: '{0}*{1}' });
  run({ key: 'bankSharesAfter', label: 'Bank shares in the issuer after allotment', category: 'exposure', unit: 'SHARES', period: null, formula: 'Shares already held + Proposed shares', inputs: [fi('exp.issuerShares'), mi('proposedShares')], fn: ([a, b]) => a + b, xl: '{0}+{1}' });
  run({ key: 'bankHoldingPct', label: 'Bank holding after allotment', category: 'exposure', unit: 'PCT', period: null, formula: '(Shares already held + Proposed shares) / Post-issue equity shares x 100', inputs: [mi('bankSharesAfter'), fi('cap.postIssueShares')], den: [1], fn: ([a, b]) => (a / b) * 100, xl: '({0}/{1})*100' });
  run({ key: 'industryAfter', label: 'Industry IPO book after the proposal', category: 'exposure', unit: 'INR', period: null, formula: 'Existing IPO investment in the industry + Proposed investment', inputs: [fi('exp.industry'), mi('proposedInvestment')], fn: ([a, b]) => a + b, xl: '{0}+{1}' });
  run({ key: 'groupAfter', label: 'Group IPO book after the proposal', category: 'exposure', unit: 'INR', period: null, formula: 'Existing IPO investment in the business group + Proposed investment', inputs: [fi('exp.group'), mi('proposedInvestment')], fn: ([a, b]) => a + b, xl: '{0}+{1}' });
  run({ key: 'issuerAfter', label: 'Investment in the issuer after the proposal', category: 'exposure', unit: 'INR', period: null, formula: 'Existing investment in the issuer + Proposed investment', inputs: [fi('exp.issuer'), mi('proposedInvestment')], fn: ([a, b]) => a + b, xl: '{0}+{1}' });
  run({ key: 'annualAfter', label: 'IPO investments in the year after the proposal', category: 'exposure', unit: 'INR', period: null, formula: 'IPO investments in the financial year to date + Proposed investment', inputs: [fi('exp.ipoYtd'), mi('proposedInvestment')], fn: ([a, b]) => a + b, xl: '{0}+{1}' });
  run({ key: 'ipoBookAfter', label: 'IPO book after the proposal', category: 'exposure', unit: 'INR', period: null, formula: 'IPO book outstanding + Proposed investment', inputs: [fi('exp.ipoOutstanding'), mi('proposedInvestment')], fn: ([a, b]) => a + b, xl: '{0}+{1}' });
  run({ key: 'directCmeAfterPct', label: 'Direct capital market exposure after the proposal', category: 'exposure', unit: 'PCT', period: null, formula: '(Direct CME + Proposed investment) / Net worth x 100', inputs: [fi('exp.directCme'), mi('proposedInvestment'), fi('exp.netWorth')], den: [2], negDenMeaningless: true, fn: ([a, b, c]) => ((a + b) / c) * 100, xl: '(({0}+{1})/{2})*100' });
  run({ key: 'aggregateCmeAfterPct', label: 'Aggregate capital market exposure after the proposal', category: 'exposure', unit: 'PCT', period: null, formula: '(Aggregate CME + Proposed investment) / Net worth x 100', inputs: [fi('exp.aggregateCme'), mi('proposedInvestment'), fi('exp.netWorth')], den: [2], negDenMeaningless: true, fn: ([a, b, c]) => ((a + b) / c) * 100, xl: '(({0}+{1})/{2})*100' });
  const asOf = fields['exp.asOf'];
  run({
    key: 'exposureAgeDays', label: 'Age of the exposure summary', category: 'exposure', unit: 'DAYS', period: null, formula: 'Appraisal date - Exposure data as-on date',
    inputs: [{ ...fi('exp.asOf'), value: typeof asOf?.value === 'string' && OK_FIELD.has(asOf.status) ? 0 : null, unit: 'DATE' }],
    fn: () => daysBetween(`${asOf!.value as string}T00:00:00+05:30`, `${params.appraisalDate}T00:00:00+05:30`),
    xl: '{p:appraisalDate}-{0}',
    notes: typeof asOf?.value === 'string' ? [`As on ${asOf.value}; appraisal date ${params.appraisalDate}`] : [],
  });

  // acquisition price and stop-loss
  const acqInput: MetricInput =
    params.acquisitionPrice !== null && params.acquisitionPrice !== undefined
      ? pi('acquisitionPrice', 'Acquisition price (case parameter)', params.acquisitionPrice, 'INR_PER_SHARE')
      : fields['issue.finalPrice'] && OK_FIELD.has(fields['issue.finalPrice'].status)
        ? fi('issue.finalPrice', 'Final issue price')
        : mi('bidPrice', 'Bid price (acquisition price assumed)');
  run({ key: 'acquisitionPrice', label: 'Acquisition price', category: 'exposure', unit: 'INR_PER_SHARE', period: null, formula: acqInput.kind === 'parameter' ? 'Case parameter' : acqInput.ref === 'issue.finalPrice' ? 'Final issue price' : 'Bid price until allotment', inputs: [acqInput], fn: ([a]) => a, xl: acqInput.kind === 'parameter' ? '{0}' : 'IF({p:acquisitionPrice}>0,{p:acquisitionPrice},{0})' });
  run({ key: 'stopLossPrice', label: 'Stop-loss trigger price', category: 'exposure', unit: 'INR_PER_SHARE', period: null, formula: 'Acquisition price x (1 - Stop-loss % / 100)', inputs: [mi('acquisitionPrice'), fi('pol.stopLossPct')], fn: ([a, b]) => a * (1 - b / 100), xl: '{0}*(1-{1}/100)' });
  run({ key: 'listingGainPct', label: 'Listing gain (NSE listing price)', category: 'market', unit: 'PCT', period: null, formula: '(Listing price / Acquisition price - 1) x 100', inputs: [fi('mkt.listingPriceNse'), mi('acquisitionPrice')], den: [1], fn: ([a, b]) => (a / b - 1) * 100, xl: '({0}/{1}-1)*100' });
  run({ key: 'returnToCmpPct', label: 'Return to current market price', category: 'market', unit: 'PCT', period: null, formula: '(Current market price / Acquisition price - 1) x 100', inputs: [fi('mkt.cmp'), mi('acquisitionPrice')], den: [1], fn: ([a, b]) => (a / b - 1) * 100, xl: '({0}/{1}-1)*100' });
  run({ key: 'cmpToStopLoss', label: 'Current price above the stop-loss trigger', category: 'market', unit: 'PCT', period: null, formula: '(Current market price / Stop-loss trigger price - 1) x 100', inputs: [fi('mkt.cmp'), mi('stopLossPrice')], den: [1], fn: ([a, b]) => (a / b - 1) * 100, xl: '({0}/{1}-1)*100' });
  run({ key: 'freeFloatMcapRatio', label: 'Free-float market cap ratio (exchange basis)', category: 'market', unit: 'PCT', period: null, formula: 'Free-float market capitalisation / Total market capitalisation x 100 (exchange definition, information only)', inputs: [fi('mkt.freeFloatMarketCap'), fi('mkt.marketCap')], den: [1], fn: ([a, b]) => (a / b) * 100, xl: '({0}/{1})*100' });
  void cap;
  return { metrics, uncertainty: unc };
}

// Draft IC note from a template. Each section keeps three kinds of content apart: extracted
// facts (with source and page), system calculations (with formula) and drafted narrative.
// Missing and not-applicable items are listed, never filled in.

import { raised, type RedFlagCheck } from '../redflags/detect';
import type { Board, CaseParameters, Citation, ComplianceRecord, ComplianceSummary, ContentLabel, ExceptionRecord, FieldRecord, MetricRecord, NoteItem, NoteSection, NoteTable, SourceDocument, TableValue } from '../types';
import type { CaseData } from '../pipeline';
import type { CaseState } from '../review/events';
import type { CasePeriods } from '../resolve/reconcile';
import type { CrossCheckResult } from '../resolve/crossChecks';
import { templateFor, NoteTemplate } from './templates';
import { draftNarrative } from '../narrative/extractive';
import { modelName } from '../ai/claude';
import { formatValue } from '../util/format';
import { fmtDate, fmtDateTime } from '../util/dates';
import { fmtCrore, fmtIndian, fmtPct } from '../util/numbers';
import { periodLabel } from '../catalog/periods';
import { FIELD_MAP } from '../catalog/fields';
import { DOC_TYPE_LABELS } from '../catalog/sources';
import { EXCEPTION_TYPE_LABELS, FIELD_FALLBACK } from '../exceptions/build';

export interface IcNote {
  title: string;
  subtitle: string;
  template: { id: string; name: string; board: Board; version: string };
  appraisalDate: string;
  referenceTime: string;
  caseVersion: number;
  status: CaseState['note'];
  sections: NoteSection[];
  disclaimer: string[];
  legend: Record<ContentLabel, string>;
}

export const LEGEND: Record<ContentLabel, string> = {
  'extracted-fact': 'Extracted fact: read from a source document, with document and page',
  'system-calculation': 'System calculation: computed by a fixed formula from cited inputs',
  'ai-narrative': 'Drafted narrative: generated text for the analyst to review and edit',
  'analyst-input': 'Analyst input: entered or edited by a named person, with reason',
  'policy-check': 'Policy check: rule from the Investment Policy, with clause',
};

const OK = new Set(['validated', 'single-source', 'low-confidence', 'reviewer-corrected', 'reviewer-resolved', 'analyst-input']);

export interface NoteInput {
  data: CaseData;
  docs: SourceDocument[];
  params: CaseParameters;
  state: CaseState;
  fields: Record<string, FieldRecord>;
  metrics: Record<string, MetricRecord>;
  policy: { records: ComplianceRecord[]; summary: ComplianceSummary };
  exceptions: ExceptionRecord[];
  periods: CasePeriods;
  checks: CrossCheckResult[];
  redFlags: RedFlagCheck[];
  summary: NoteItem[];
}

function citationsOf(r: FieldRecord): Citation[] {
  const out: Citation[] = [];
  if (r.primary) out.push(r.primary.citation);
  const seenDocs = new Set(out.map((c) => c.docId));
  for (const c of r.candidates) {
    if (out.length >= 3) break;
    if (seenDocs.has(c.citation.docId) || r.setAside?.some((s) => s.candidateId === c.id)) continue;
    seenDocs.add(c.citation.docId);
    out.push(c.citation);
  }
  return out;
}

/** fields shown as a table of quoted statements, and the table that shows each */
const QUOTED_TABLES: Record<string, string> = { 'issuer.industryMarket': 'industry-market', 'issuer.strengths': 'strengths', 'issuer.directors': 'directors', 'issue.underwriters': 'underwriters', 'risk.litigationSummary': 'litigation-summary', 'risk.contingentTable': 'contingent-liabilities' };

/** The person behind a value they corrected, selected or entered, as a citation. */
function personCitation(ov: NonNullable<FieldRecord['override']>): Citation {
  return { docId: 'review', fileName: `Reviewer input by ${ov.by}`, docType: 'OTHER', page: null, excerpt: `${ov.reason}${ov.source ? ` (source: ${ov.source})` : ''}` };
}

/**
 * The label and citations of a row of a table field shown as printed. A table a person corrected or
 * entered is theirs, cited to them; a table as read cites the page of each row, quoting its text.
 */
function tableRowSource(t: FieldRecord, page: number | null, quote: string): { label: ContentLabel; citations: Citation[] } {
  if ((t.status === 'reviewer-corrected' || t.status === 'analyst-input') && t.override)
    return { label: 'analyst-input', citations: [...(t.override.citation ? [t.override.citation] : []), personCitation(t.override)] };
  const c = t.primary?.citation;
  if (!c) return { label: 'extracted-fact', citations: [] };
  return { label: 'extracted-fact', citations: [page !== null && page !== c.page ? { ...c, page, printedPage: null, excerpt: quote, bbox: null } : c] };
}

function factItem(r: FieldRecord): NoteItem {
  const isAnalyst = r.status === 'analyst-input' || r.status === 'reviewer-corrected';
  const status = r.status === 'conflict' ? 'conflict - unresolved' : r.status;
  const value = r.unit === 'TABLE' ? `table of ${(r.value as TableValue).rows.length} rows` : formatValue(r.value, r.unit);
  return {
    label: isAnalyst ? 'analyst-input' : 'extracted-fact',
    text: `${r.label}${r.period ? ` (${periodLabel(r.period)})` : ''}: ${value}${r.status === 'conflict' ? ' [proposed, not confirmed]' : ''}`,
    refs: [r.id],
    // a value accepted from a checked AI reading cites the page it was read from, then the person who accepted it
    citations:
      isAnalyst && r.override
        ? [...(r.override.citation ? [r.override.citation] : []), personCitation(r.override)]
        : citationsOf(r),
    status,
    parts: { name: `${r.label}${r.period ? ` (${periodLabel(r.period)})` : ''}`, value: `${value}${r.status === 'conflict' ? ' [proposed, not confirmed]' : ''}` },
  };
}

function calcItem(m: MetricRecord): NoteItem {
  return {
    label: 'system-calculation',
    text: `${m.label}${m.period ? ` (${periodLabel(m.period)})` : ''}: ${m.status === 'ok' ? formatValue(m.value, m.unit) : `not computed (${m.status.replace(/-/g, ' ')})`}. Formula: ${m.formula}`,
    refs: [`metric:${m.id}`],
    citations: m.inputs.flatMap((i) => (i.citation ? [i.citation] : [])).slice(0, 4),
    status: m.status,
    parts: { name: `${m.label}${m.period ? ` (${periodLabel(m.period)})` : ''}`, value: m.status === 'ok' ? formatValue(m.value, m.unit) : `not computed (${m.status.replace(/-/g, ' ')})`, formula: m.formula },
  };
}

/**
 * Facts the note may show as calculated where no document is read for them: those of FIELD_FALLBACK,
 * and the average P/E of the listed peers, worked out from the peers' printed P/Es. The average is
 * not a stand-in for the field (the offer document may average another set of peers), so its
 * exception stays as it is; the note shows the calculation, said to be one.
 */
const NOTE_FALLBACK: Record<string, string> = { ...FIELD_FALLBACK, 'val.peerPeAvg': 'peerPeAvgComputed' };

/**
 * A fact the documents do not print but the engine works out from printed figures (NOTE_FALLBACK):
 * shown as present, and said to be calculated, with its formula and inputs. The field itself stays
 * missing, and its exception says the calculation is not filled in as the field's value.
 */
function fallbackItem(r: FieldRecord, m: MetricRecord): NoteItem {
  const value = formatValue(m.value, m.unit);
  const inputs = m.inputs.map((i) => `${i.label}${i.period ? ` (${periodLabel(i.period)})` : ''} ${i.value === null ? 'not available' : formatValue(i.value, i.unit)}`).join('; ');
  return {
    label: 'system-calculation',
    text: `${r.label}: ${value}, calculated, not read from the documents. Formula: ${m.formula}. Inputs: ${inputs}`,
    refs: [r.id, `metric:${m.id}`],
    citations: m.inputs.flatMap((i) => (i.citation ? [i.citation] : [])).slice(0, 4),
    status: 'calculated, not read from the documents',
    parts: { name: r.label, value: `${value} (calculated, not read from the documents)`, formula: m.formula },
  };
}

/** A value a person recorded as not disclosed in the documents: shown in its section, with the pages checked and who recorded it. */
function notDisclosedItem(r: FieldRecord): NoteItem {
  const nd = r.notDisclosed!;
  const name = `${r.label}${r.period ? ` (${periodLabel(r.period)})` : ''}`;
  return {
    label: 'analyst-input',
    text: `${name}: not disclosed in the documents (pages checked: ${nd.pages})`,
    refs: [r.id],
    citations: [{ docId: 'review', fileName: `Recorded by ${nd.by}`, docType: 'OTHER', page: null, excerpt: nd.reason }],
    status: 'not disclosed',
    parts: { name, value: `Not disclosed in the documents (pages checked: ${nd.pages})` },
  };
}

export function buildNote(input: NoteInput): IcNote {
  const { fields, metrics, policy, periods, params, state, docs, exceptions } = input;
  const template: NoteTemplate = templateFor(params.board);
  const issuer = typeof fields['issuer.name']?.value === 'string' ? (fields['issuer.name'].value as string) : 'Issuer';
  const f = (id: string) => fields[id];

  // A value a person entered or corrected (not a reading they selected) is theirs: a row that shows
  // it is labelled and cited as theirs, and nothing that shows it or is worked out from it goes to a
  // model (rule 5).
  const personSet = new Set(Object.values(fields).filter((r) => (r.status === 'reviewer-corrected' || r.status === 'analyst-input') && !!r.override).map((r) => r.id));
  const restsOn = new Map<string, boolean>();
  const restsOnPerson = (ref: string, seen = new Set<string>()): boolean => {
    if (personSet.has(ref)) return true;
    if (!ref.startsWith('metric:')) return false;
    const known = restsOn.get(ref);
    if (known !== undefined) return known;
    if (seen.has(ref)) return false;
    seen.add(ref);
    const m = metrics[ref.slice('metric:'.length)];
    const v = !!m && m.inputs.some((i) => (i.kind === 'field' ? personSet.has(i.ref) : i.kind === 'metric' ? restsOnPerson(`metric:${i.ref}`, seen) : false));
    restsOn.set(ref, v);
    return v;
  };
  const markPersonValues = (items: NoteItem[], tables: NoteTable[]) => {
    for (const it of items) if (it.refs.some((x) => restsOnPerson(x))) it.fromPerson = true;
    for (const t of tables)
      for (const row of t.rows) {
        const refs = row.refs ?? [];
        if (!refs.some((x) => restsOnPerson(x))) continue;
        row.fromPerson = true;
        // a row read from the documents that shows a value a person entered: theirs, cited to them too
        const theirs = refs.filter((x) => personSet.has(x));
        if (theirs.length && row.label === 'extracted-fact') {
          row.label = 'analyst-input';
          const own = theirs.flatMap((x) => {
            const ov = fields[x].override!;
            return [...(ov.citation ? [ov.citation] : []), personCitation(ov)];
          });
          // a row of the person's values alone cites them alone; a row with other values keeps their pages
          const fieldRefs = refs.filter((x) => !!fields[x]);
          row.citations = theirs.length === fieldRefs.length ? own : [...own, ...(row.citations ?? [])];
        }
      }
  };
  const okNum = (id: string): number | null => (fields[id] && OK.has(fields[id].status) && typeof fields[id].value === 'number' ? (fields[id].value as number) : null);
  const mval = (id: string) => (metrics[id] && metrics[id].status === 'ok' ? metrics[id].value : null);
  const allP = [...periods.annual, ...periods.stub];
  // What a row of a period table stands on: the fields or calculations it shows, for the periods
  // that have one. A section showing the row depends on them (stale approvals, maker-checker).
  const periodRefs = (kind: 'f' | 'm', key: string): string[] => allP.map((p) => `${key}@${p}`).filter((id) => (kind === 'f' ? fields[id] : metrics[id])).map((id) => (kind === 'f' ? id : `metric:${id}`));

  /** A table of quoted statements, [text, page] rows: each row cites its page of the field's document. */
  const quotedRows = (id: string, title: string): NoteTable | null => {
    const t = f(id);
    if (!t || !OK.has(t.status) || !t.value || !t.primary) return null;
    return {
      title,
      columns: (t.value as TableValue).columns,
      rows: (t.value as TableValue).rows.map((r) => ({
        cells: [String(r[0] ?? ''), String(r[1] ?? '')],
        refs: [t.id],
        // a statement cut short in the table is quoted as far as it goes
        ...tableRowSource(t, Number.isFinite(Number(r[1])) ? Number(r[1]) : null, String(r[0] ?? '').replace(/…$/, '')),
      })),
    };
  };
  const tables: Record<string, () => NoteTable | null> = {
    'policy-summary': () => ({
      title: 'Policy check summary',
      columns: ['Check', 'Clause', 'Status'],
      rows: policy.records.filter((r) => r.mandatory).map((r) => ({ cells: [r.rule, r.clause, r.status.replace('-', ' ')], label: 'policy-check' as ContentLabel, emphasis: r.status === 'fail', refs: [`rule:${r.ruleId}`] })),
      note: policy.summary.indicativeOutcome,
    }),
    'selling-shareholders': () => {
      const t = f('issue.sellingShareholders');
      if (!t || !OK.has(t.status) || !t.value) return null;
      const v = t.value as TableValue;
      return { title: 'Selling shareholders', columns: v.columns, rows: v.rows.map((r) => ({ cells: r.map((x) => (typeof x === 'number' ? fmtIndian(x, Number.isInteger(x) ? 0 : 2) : String(x ?? ''))), label: 'extracted-fact' as ContentLabel, refs: [t.id], citations: t.primary ? [t.primary.citation] : [] })) };
    },
    // statements quoted from the offer document, each row citing its own page
    'industry-market': () => quotedRows('issuer.industryMarket', 'Market size and growth (Industry Overview)'),
    strengths: () => quotedRows('issuer.strengths', 'Strengths, as the offer document words them'),
    // the board in the document's own words, each row citing the page of the profile
    directors: () => {
      const t = f('issuer.directors');
      if (!t || !OK.has(t.status) || !t.value || !t.primary) return null;
      const v = t.value as TableValue;
      const age = v.columns.indexOf('Age');
      return {
        title: 'Board of directors',
        columns: v.columns,
        rows: v.rows.map((r) => {
          const page = Number(r[r.length - 1]);
          return { cells: r.map((x, i) => (x === null || x === '' ? (i === age ? 'not read' : '-') : String(x))), refs: [t.id], ...tableRowSource(t, Number.isFinite(page) ? page : null, String(r[4] ?? r[0] ?? '').replace(/\s\[\.\.\.\]$/, '')) };
        }),
        note: t.primary.notes?.find((n) => /^The document states a board of/.test(n)),
      };
    },
    underwriters: () => {
      const t = f('issue.underwriters');
      if (!t || !OK.has(t.status) || !t.value || !t.primary) return null;
      const v = t.value as TableValue;
      return { title: 'Underwriters', columns: v.columns, rows: v.rows.map((r) => ({ cells: r.map((x, i) => (typeof x === 'number' && i === 1 ? fmtIndian(x, 0) : String(x ?? '-'))), refs: [t.id], ...tableRowSource(t, Number(r[2]) || null, String(r[0] ?? '')) })) };
    },
    // every check the proposal does not meet, with the clause, the limit and by how much
    deviations: () => {
      const fails = policy.records.filter((r) => r.status === 'fail');
      const open = policy.records.filter((r) => r.status === 'manual-review' || r.status === 'conditional');
      return {
        title: fails.length ? `${fails.length} deviation${fails.length > 1 ? 's' : ''} from the policy` : 'No deviation found in the checks made',
        columns: ['Check', 'Clause', 'Policy requires', 'Proposal', 'Deviation', 'Needs'],
        rows: fails.length
          ? fails.map((r) => ({ cells: [r.rule, r.clause, r.threshold, r.actual || '-', r.finding ?? r.reasons[0] ?? '-', r.utilisation ? 'IC exception approval, or a lower amount' : 'IC exception approval'], label: 'policy-check' as ContentLabel, emphasis: true, refs: [`rule:${r.ruleId}`], citations: r.inputs.filter((i) => i.ref.startsWith('pol.')).flatMap((i) => (i.citation ? [i.citation] : [])).slice(0, 1) }))
          : [{ cells: ['None', '-', '-', '-', 'No check made finds the proposal outside the policy', '-'], label: 'policy-check' as ContentLabel, refs: [] }],
        note: open.length ? `${open.length} check${open.length > 1 ? 's are' : ' is'} not settled yet: ${open.map((r) => r.rule).join('; ')}.` : undefined,
      };
    },
    // what the bid would be allotted at different levels of subscription: arithmetic, not a forecast
    'expected-allotment': () => {
      const shares = metrics.proposedShares;
      const price = metrics.bidPrice;
      const post = f('cap.postIssueShares');
      if (shares?.status !== 'ok' || price?.status !== 'ok' || !shares.value || !price.value) return null;
      const qib = f('mkt.subscriptionQib');
      const now = qib && OK.has(qib.status) && typeof qib.value === 'number' && qib.value > 0 ? qib.value : null;
      const total = post && OK.has(post.status) && typeof post.value === 'number' ? post.value : null;
      const rows = [1, 2, 5, 10, 25, 50, 100].map((t) => ({ t, actual: false })).concat(now ? [{ t: now, actual: true }] : []).sort((a, b) => a.t - b.t);
      return {
        title: 'Expected allotment at different levels of subscription',
        columns: ['QIB portion subscribed', 'Shares allotted', 'Amount at the bid price (₹ crore)', 'Part of the bid allotted', 'Share of post-issue capital'],
        rows: rows.map(({ t, actual }) => {
          const got = Math.floor(shares.value! / Math.max(1, t));
          return { cells: [`${fmtIndian(t, Number.isInteger(t) ? 0 : 2)} times${actual ? ' (subscription as read)' : ''}`, fmtIndian(got, 0), fmtIndian((got * price.value!) / 1e7, 2), fmtPct((got / shares.value!) * 100, 1), total ? fmtPct((got / total) * 100, 3) : 'n/a'], label: 'system-calculation' as ContentLabel, emphasis: actual, refs: ['metric:proposedShares', 'metric:bidPrice', ...(total ? ['cap.postIssueShares'] : []), ...(actual ? ['mkt.subscriptionQib'] : [])] };
        }),
        note: 'Arithmetic, not a forecast: the bid divided by the number of times the QIB portion is subscribed, as QIB allotment is proportionate. The part first reserved for mutual funds is left out, so a bank may be allotted slightly less. The limit checks use the full bid.',
      };
    },
    'fresh-issue-use': () => {
      const t = f('objects.freshIssueUse');
      if (!t || !OK.has(t.status) || !t.value) return null;
      const v = t.value as TableValue;
      return { title: 'Use of fresh issue proceeds', columns: v.columns, rows: v.rows.map((r) => ({ cells: r.map((x) => (typeof x === 'number' ? fmtIndian(x, 2) : String(x ?? ''))), label: 'extracted-fact' as ContentLabel, refs: [t.id], citations: t.primary ? [t.primary.citation] : [] })) };
    },
    'financial-summary': () => {
      const row = (label: string, kind: 'f' | 'm', key: string, unit: 'INR' | 'PCT' | 'INR_PER_SHARE'): NoteTable['rows'][number] => ({
        cells: [label, ...allP.map((p) => {
          const v = kind === 'f' ? okNum(`${key}@${p}`) : mval(`${key}@${p}`);
          return v === null ? 'n/a' : unit === 'INR' ? fmtIndian(v / 1e7, 2) : unit === 'PCT' ? fmtIndian(v, 2) : fmtIndian(v, 2);
        })],
        label: kind === 'f' ? 'extracted-fact' : 'system-calculation',
        refs: periodRefs(kind, key),
        citations: kind === 'f' ? allP.flatMap((p) => (f(`${key}@${p}`)?.primary ? [f(`${key}@${p}`)!.primary!.citation] : [])).slice(0, 1) : [],
      });
      return {
        title: 'Financial summary (restated; ₹ crore unless stated)',
        columns: ['Item', ...allP.map(periodLabel)],
        rows: [
          row('Revenue from operations', 'f', 'fin.revenue', 'INR'),
          row('Revenue growth (%)', 'm', 'revenueGrowth', 'PCT'),
          row('Total income', 'f', 'fin.totalIncome', 'INR'),
          row('EBITDA', 'm', 'ebitda', 'INR'),
          row('EBITDA margin (%)', 'm', 'ebitdaMargin', 'PCT'),
          row('Profit after tax', 'f', 'fin.pat', 'INR'),
          row('PAT margin (%)', 'm', 'patMargin', 'PCT'),
          row('Diluted EPS (₹)', 'f', 'fin.epsDiluted', 'INR_PER_SHARE'),
          row('Return on equity (%)', 'm', 'roe', 'PCT'),
          row('Return on capital employed (%)', 'm', 'roce', 'PCT'),
        ],
        note: 'Part-year figures are not annualised. Calculated rows use the formulas shown in the workings; where the issuer reports the same measure, a figure that differs is listed as an exception.',
      };
    },
    'balance-summary': () => {
      const row = (label: string, kind: 'f' | 'm', key: string, unit: 'INR' | 'X' | 'D'): NoteTable['rows'][number] => ({
        cells: [label, ...allP.map((p) => {
          const v = kind === 'f' ? okNum(`${key}@${p}`) : mval(`${key}@${p}`);
          return v === null ? 'n/a' : unit === 'INR' ? fmtIndian(v / 1e7, 2) : unit === 'X' ? fmtIndian(v, 2) : fmtIndian(v, 0);
        })],
        label: kind === 'f' ? 'extracted-fact' : 'system-calculation',
        refs: periodRefs(kind, key),
      });
      return {
        title: 'Balance sheet and cash flow (₹ crore unless stated)',
        columns: ['Item', ...allP.map(periodLabel)],
        rows: [
          row('Total equity', 'f', 'fin.totalEquity', 'INR'),
          row('Total borrowings', 'm', 'totalDebt', 'INR'),
          row('Debt to equity (x)', 'm', 'debtEquity', 'X'),
          row('Net debt', 'm', 'netDebt', 'INR'),
          row('Net cash from operations', 'f', 'fin.cfo', 'INR'),
          row('Capital expenditure', 'f', 'fin.capex', 'INR'),
          row('Free cash flow', 'm', 'fcf', 'INR'),
          row('Current ratio (x)', 'm', 'currentRatio', 'X'),
          row('Working capital days, reported', 'f', 'kpi.workingCapitalDays', 'D'),
          row('Working capital days, closing balances', 'm', 'workingCapitalDays', 'D'),
        ],
      };
    },
    'kpi-reconciliation': () => {
      const ms = Object.values(metrics).filter((m) => m.reported && m.status === 'ok');
      return {
        title: 'Reported figures against recalculation',
        columns: ['Metric', 'Period', 'Computed', 'Reported', 'Difference', 'Result'],
        rows: ms.map((m) => {
          const def = m.messages.find((x) => /for reference/.test(x));
          const fmt = (v: number) => (m.unit === 'INR' ? fmtIndian(v / 1e7, 4) + ' cr' : fmtIndian(v, 4));
          return {
            cells: [m.label, m.period ? periodLabel(m.period) : '-', fmt(m.value!), fmt(m.reported!.value), fmt(m.reported!.difference), def ? 'Definition differs' : m.reported!.withinTolerance ? 'Within rounding' : 'Differs'],
            label: 'system-calculation' as ContentLabel,
            refs: [`metric:${m.id}`],
            citations: [m.reported!.citation],
            emphasis: !def && !m.reported!.withinTolerance,
          };
        }),
        note: 'Within rounding means the difference is no larger than the rounding of the disclosed inputs and of the reported figure.',
      };
    },
    peers: () => {
      const t = f('val.peers');
      if (!t || !OK.has(t.status) || !t.value) return null;
      const v = t.value as TableValue;
      return { title: 'Listed peers (basis for offer price)', columns: v.columns, rows: v.rows.map((r) => ({ cells: r.map((x) => (typeof x === 'number' ? fmtIndian(x, 2) : String(x ?? ''))), label: 'extracted-fact' as ContentLabel, refs: [t.id], citations: t.primary ? [t.primary.citation] : [] })) };
    },
    'anchor-top': () => {
      const t = f('anchor.allocations');
      if (!t || !OK.has(t.status) || !t.value) return null;
      const v = t.value as TableValue;
      const ci = (re: RegExp) => v.columns.findIndex((c) => re.test(c));
      const iName = ci(/investor|name/i);
      const iCat = ci(/category/i);
      const iSh = ci(/shares/i);
      const iPct = ci(/%|percent/i);
      const iAmt = ci(/amount|value/i);
      const rows = [...v.rows].sort((a, b) => (Number(b[iSh]) || 0) - (Number(a[iSh]) || 0)).slice(0, 10);
      return {
        title: `Largest anchor allocations (top 10 of ${v.rows.length})`,
        columns: ['Investor', 'Category', 'Shares', '% of anchor book', 'Amount (₹ crore)'],
        rows: rows.map((r) => ({
          cells: [String(r[iName] ?? ''), iCat >= 0 ? String(r[iCat] ?? '') : '', fmtIndian(Number(r[iSh]), 0), iPct >= 0 ? fmtIndian(Number(r[iPct]), 2) : '', iAmt >= 0 ? fmtIndian(Number(r[iAmt]) / 1e7, 2) : ''],
          label: 'extracted-fact' as ContentLabel,
          refs: [t.id],
          citations: t.primary ? [t.primary.citation] : [],
        })),
      };
    },
    // the Red Flag Detector: what it raised, with the rule and the page, and what it could not check
    'red-flags': () => {
      const up = raised(input.redFlags);
      const names = (status: RedFlagCheck['status']) => input.redFlags.filter((x) => x.status === status).map((x) => x.title.charAt(0).toLowerCase() + x.title.slice(1)).join('; ');
      const [open, clear] = [names('open'), names('clear')];
      return {
        title: `Red flags: ${up.length} of ${input.redFlags.length} checks raised`,
        columns: ['Red flag', 'Level', 'What was found', 'Rule applied'],
        rows: up.length
          ? up.map((x) => ({ cells: [x.title, x.level ?? '', x.finding, x.rule], label: 'system-calculation' as ContentLabel, emphasis: x.level === 'high', refs: x.refs, citations: x.citations }))
          : [{ cells: ['None raised', '-', 'No check made found a red flag', '-'], label: 'system-calculation' as ContentLabel, refs: [] }],
        note: `${open ? `Not checked, because the documents did not give what the check needs: ${open}. ` : ''}${clear ? `Checked and not raised: ${clear}. ` : ''}The levels are VeriIPO's own screening levels, not limits of the Investment Policy. A flag is a prompt to look, not a decision.`,
      };
    },
    'top-risks': () => {
      const t = f('risk.topRisks');
      if (!t || !OK.has(t.status) || !t.value) return null;
      const v = t.value as TableValue;
      return { title: 'Risk factors (first ten, as listed in the RHP)', columns: v.columns, rows: v.rows.map((r) => ({ cells: r.map((x) => String(x ?? '')), label: 'extracted-fact' as ContentLabel, refs: [t.id], citations: t.primary ? [t.primary.citation] : [] })) };
    },
    // the SEBI table as printed: the note shows the figures, it never adds them up
    'litigation-summary': () => {
      const t = f('risk.litigationSummary');
      if (!t || !OK.has(t.status) || !t.value) return null;
      const v = t.value as TableValue;
      return {
        title: 'Summary of outstanding litigation (as printed in the offer document)',
        columns: v.columns,
        rows: v.rows.map((r, i) => ({ cells: r.map((x) => String(x ?? '')), refs: [t.id], ...tableRowSource(t, v.rowPages?.[i] ?? null, r.map((x) => String(x ?? '')).join(' ')) })),
      };
    },
    'contingent-liabilities': () => {
      const t = f('risk.contingentTable');
      if (!t || !OK.has(t.status) || !t.value) return null;
      const v = t.value as TableValue;
      return {
        title: 'Summary of contingent liabilities (as printed in the offer document)',
        columns: v.columns,
        rows: v.rows.map((r) => ({ cells: r.map((x) => String(x ?? '')), refs: [t.id], ...tableRowSource(t, null, '') })),
      };
    },
    'policy-checks': () => ({
      title: 'Policy checks',
      columns: ['Rule', 'Clause', 'Threshold', 'Actual', 'Status'],
      rows: policy.records.map((r) => ({ cells: [`${r.ruleId} ${r.rule}${r.mandatory ? '' : ' (non-mandatory)'}`, r.clause, r.threshold, r.actual || '-', r.status.replace('-', ' ')], label: 'policy-check' as ContentLabel, emphasis: r.status === 'fail' || r.status === 'manual-review', refs: [`rule:${r.ruleId}`], citations: r.clausePage ? r.inputs.filter((i) => i.ref.startsWith('pol.')).flatMap((i) => (i.citation ? [i.citation] : [])).slice(0, 1) : [] })),
      note: policy.summary.indicativeOutcome,
    }),
    utilisation: () => {
      const rs = policy.records.filter((r) => r.utilisation);
      if (!rs.length) return null;
      return {
        title: 'Limit utilisation and headroom (₹ crore)',
        columns: ['Limit', 'Limit amount', 'Existing', 'Proposed', 'After proposal', 'Headroom', 'Used'],
        rows: rs.map((r) => {
          const u = r.utilisation!;
          return { cells: [`${r.rule} (${r.clause})`, fmtIndian(u.limit / 1e7, 2), fmtIndian(u.used / 1e7, 2), fmtIndian(u.proposed / 1e7, 2), fmtIndian(u.total / 1e7, 2), fmtIndian(u.headroom / 1e7, 2), fmtPct(u.utilisationPct, 1)], label: 'system-calculation' as ContentLabel, emphasis: u.headroom < 0, refs: [`rule:${r.ruleId}`] };
        }),
      };
    },
    exceptions: () => {
      const open = exceptions.filter((e) => e.status === 'open');
      const closed = exceptions.filter((e) => e.status !== 'open');
      return {
        title: `Exceptions: ${open.length} open, ${closed.length} resolved or accepted`,
        columns: ['Severity', 'Type', 'Item', 'Status'],
        rows: [...open, ...closed].slice(0, 40).map((e) => ({ cells: [e.severity, EXCEPTION_TYPE_LABELS[e.type], e.title, e.status === 'open' ? 'Open' : `${e.status === 'resolved' ? 'Resolved' : 'Accepted'} by ${e.resolution?.by ?? ''}`], emphasis: e.status === 'open' && (e.severity === 'critical' || e.severity === 'high'), refs: [e.fieldId, e.metricId ? `metric:${e.metricId}` : null, e.ruleId ? `rule:${e.ruleId}` : null].filter((x): x is string => !!x), citations: e.citations.slice(0, 2) })),
        note: exceptions.length > 40 ? `${exceptions.length - 40} more in the exception report.` : undefined,
      };
    },
    // the proposal as the analyst set it in the case: the inputs of the calculations above, not facts read from a document
    'proposal-parameters': () => ({
      title: 'The proposal as set in the case',
      columns: ['Item', 'Value'],
      rows: [
        { cells: ['Application category', params.bidCategory], label: 'analyst-input' as ContentLabel, refs: ['param:bidCategory'] },
        { cells: ['Proposed amount', params.proposedAmountInr === null ? 'not set' : fmtCrore(params.proposedAmountInr)], label: 'analyst-input' as ContentLabel, emphasis: params.proposedAmountInr === null, refs: ['param:proposedAmountInr'] },
        { cells: ['Bid price', params.bidPrice === null ? 'cap of the price band' : `₹${fmtIndian(params.bidPrice, 2)} as entered`], label: 'analyst-input' as ContentLabel, refs: ['param:bidPrice'] },
        { cells: ['Appraisal date', fmtDate(params.appraisalDate)], label: 'analyst-input' as ContentLabel, refs: ['param:appraisalDate'] },
      ],
    }),
    // what the analyst's decision must deal with: breaches and their approval, checks still open, open critical exceptions
    'decision-points': () => {
      const rows: NoteTable['rows'] = [];
      for (const r of policy.records.filter((x) => x.mandatory && x.status === 'fail'))
        rows.push({ cells: ['Policy breach', `${r.rule} (${r.clause})`, 'IC exception approval, or a change in the amount'], label: 'policy-check', emphasis: true, refs: [`rule:${r.ruleId}`] });
      for (const r of policy.records.filter((x) => x.mandatory && x.status !== 'pass' && x.status !== 'fail' && x.status !== 'not-applicable'))
        rows.push({ cells: ['Policy check not settled', `${r.rule} (${r.clause}): ${r.status.replace(/-/g, ' ')}`, 'A person settles it before approval'], label: 'policy-check', refs: [`rule:${r.ruleId}`] });
      for (const e of exceptions.filter((x) => x.status === 'open' && x.severity === 'critical'))
        rows.push({ cells: ['Open critical exception', e.title, 'Resolved, or accepted by a reviewer with a rationale'], emphasis: true, refs: [e.fieldId, e.metricId ? `metric:${e.metricId}` : null, e.ruleId ? `rule:${e.ruleId}` : null].filter((x): x is string => !!x), citations: e.citations.slice(0, 2) });
      if (!rows.length) rows.push({ cells: ['None', 'No policy breach, no open policy check and no open critical exception', ''], refs: [] });
      return { title: 'Before a decision', columns: ['Item', 'Detail', 'Needs'], rows };
    },
    sources: () => ({
      title: 'Documents used (source hierarchy rank: 1 is highest)',
      columns: ['Document', 'Type', 'Version / data as of', 'Rank', 'Pages (OCR)', 'Confidentiality', 'SHA-256'],
      rows: docs.map((d) => ({
        cells: [d.title, DOC_TYPE_LABELS[d.docType], d.docType === 'PUBLIC_SNAPSHOT' ? `${fmtDateTime(d.dataAsOf)}; retrieved ${fmtDateTime(d.retrievedAt)}${d.approvalStatus ? `; ${d.approvalStatus}` : ''}` : `${d.versionLabel}${d.versionDate ? `, ${fmtDate(d.versionDate)}` : ''}`, String(d.hierarchyRank), d.pageCount ? `${d.pageCount}${d.ocrPages.length ? ` (${d.ocrPages.length}${d.cloudOcrPages?.length ? `, ${d.cloudOcrPages.length} by cloud OCR` : ''})` : ''}` : '-', d.confidentiality, d.checksumSha256.slice(0, 16)],
        refs: [`doc:${d.docId}`],
      })),
    }),
  };

  /** field ids behind a set of refs, following calculations and policy checks to their inputs */
  const fieldDeps = (refs: (string | null | undefined)[], out = new Set<string>(), seen = new Set<string>()): Set<string> => {
    for (const r of refs) {
      if (!r || seen.has(r)) continue;
      seen.add(r);
      if (r.startsWith('doc:') || r.startsWith('param:')) continue;
      if (r.startsWith('metric:') || metrics[r]) {
        const m = metrics[r.replace(/^metric:/, '')];
        if (m) fieldDeps(m.inputs.map((i) => (i.kind === 'metric' ? `metric:${i.ref.replace(/^metric:/, '')}` : i.kind === 'field' ? i.ref : null)), out, seen);
        continue;
      }
      if (r.startsWith('rule:')) {
        const rec = policy.records.find((x) => x.ruleId === r.slice(5));
        if (rec) fieldDeps(rec.inputs.map((i) => (i.kind === 'metric' ? `metric:${i.ref.replace(/^metric:/, '')}` : i.kind === 'field' ? i.ref : null)), out, seen);
        continue;
      }
      out.add(r);
      // a value looked up by another field's value depends on that field too
      const basis = fields[r]?.dependsOn;
      if (basis?.length) fieldDeps(basis, out, seen);
    }
    return out;
  };

  const sectionApplicable = (id: string): string | null => {
    if (id === 'anchor') {
      const st = f('anchor.shares')?.status;
      if (st === 'not-applicable') return f('anchor.shares')?.applicability ?? 'No anchor portion';
    }
    if (id === 'market') {
      const any = ['mkt.subscriptionOverall', 'mkt.listingPriceNse', 'mkt.cmp', 'mkt.gmp'].some((k) => f(k) && OK.has(f(k)!.status));
      if (!any) return 'No market information applies at the appraisal date';
    }
    if (id === 'allotment' && params.bidCategory !== 'QIB') return 'Proportionate allotment applies to a bid in the QIB category';
    if (id === 'rating' && params.board === 'SME' && !f('rating.longTerm')?.value) return 'SME issuer without a credit rating';
    return null;
  };

  const sections: NoteSection[] = template.sections.map((spec, order) => {
    const na = sectionApplicable(spec.id);
    const verifiedFacts: NoteItem[] = [];
    const calculatedFacts: NoteItem[] = [];
    const missing: string[] = [];
    const statedAbsent: Record<string, string[]> = {};
    // calculations already shown as a fact the documents do not print
    const shownAsFact = new Set<string>();
    for (const key of spec.facts) {
      const r = f(key);
      if (!r) continue;
      if (r.status === 'not-applicable') {
        // a source's own statement that there is nothing to give is shown, once for the fields it covers
        if (r.statedAbsent && r.applicability) (statedAbsent[r.applicability] ??= []).push(r.label);
        continue;
      }
      if (r.status === 'missing') {
        if (FIELD_MAP[key].mandatory === 'optional') continue;
        const fb = NOTE_FALLBACK[key] ? metrics[NOTE_FALLBACK[key]] : null;
        // a ratio on a negative base (a P/E on a loss per share) is not a gap in the sources
        const meaningless = fb && fb.status === 'negative-denominator' ? fb.messages.find((m) => /is negative/.test(m)) : null;
        if (fb && fb.status === 'ok' && fb.value !== null) {
          calculatedFacts.push(fallbackItem(r, fb));
          shownAsFact.add(fb.id);
        } else if (r.notDisclosed) verifiedFacts.push(notDisclosedItem(r));
        else if (meaningless) missing.push(`${r.label}: not stated in the sources, and not worked out: ${meaningless}`);
        else missing.push(`${r.label} (${FIELD_MAP[key].mandatory}): not available in the sources`);
        continue;
      }
      // a table of quoted statements is shown as the section's table, not as a fact line
      if (r.unit === 'TABLE' && QUOTED_TABLES[key] && spec.tables.includes(QUOTED_TABLES[key])) continue;
      verifiedFacts.push(factItem(r));
    }
    for (const id of spec.metrics) {
      const m = metrics[id];
      if (!m || m.status === 'not-applicable' || shownAsFact.has(m.id)) continue;
      calculatedFacts.push(calcItem(m));
    }
    const tbls: NoteTable[] = [];
    for (const t of spec.tables) {
      const x = tables[t]?.();
      if (x && x.rows.length > 0) tbls.push({ ...x, id: t });
    }
    let narrative: NoteItem[] = spec.narrative && !na ? draftNarrative(spec.id, { fields, metrics, periods, policy, proposedAmountInr: params.proposedAmountInr }) : [];
    if (spec.id === 'summary') narrative = [...input.summary, ...narrative];
    const edited = state.narrative[spec.id];
    if (edited)
      narrative = [
        edited.ai
          ? { label: 'ai-narrative', text: edited.text, refs: [], citations: [], status: `drafted with ${modelName(edited.ai)} from the section's facts, figures checked, saved by ${edited.by}`, freeText: true }
          : { label: 'analyst-input', text: edited.text, refs: [], citations: [], status: `edited by ${edited.by}`, freeText: true },
      ];
    if (spec.id === 'recommendation') {
      // the section carries the proposal's figures; the recommendation and its rationale are the
      // analyst's alone, and the note cannot be submitted until they are written
      if (edited) narrative = [{ label: 'analyst-input', text: edited.text, refs: [], citations: [], status: `written by ${edited.by}`, freeText: true }];
      else missing.push('Analyst recommendation and rationale: to be written by the analyst; the system does not make investment decisions');
      if (!(params.proposedAmountInr !== null && params.proposedAmountInr > 0)) missing.push('Proposed investment amount (critical): not set in the case; the note cannot be submitted without it');
      calculatedFacts.push({ label: 'policy-check', text: policy.summary.indicativeOutcome, refs: policy.records.map((r) => `rule:${r.ruleId}`), citations: [] });
    }
    markPersonValues([...verifiedFacts, ...calculatedFacts, ...narrative], tbls);
    const sources: Citation[] = [];
    const seen = new Set<string>();
    for (const it of [...verifiedFacts, ...calculatedFacts, ...narrative]) for (const c of it.citations) {
      const k = `${c.docId}:${c.page}`;
      if (!seen.has(k)) {
        seen.add(k);
        sources.push(c);
      }
    }
    for (const [reason, labels] of Object.entries(statedAbsent)) missing.push(`${labels.join(', ')}: not applicable. ${reason}`);
    const hasContent = verifiedFacts.length + calculatedFacts.length + tbls.length + narrative.length > 0;
    const criticalMissing = missing.filter((m) => /\(critical\)/.test(m)).length;
    const deps = fieldDeps([...verifiedFacts, ...calculatedFacts, ...narrative].flatMap((i) => i.refs).concat(tbls.flatMap((t) => t.rows.flatMap((r) => r.refs ?? []))));
    const sec = state.sections[spec.id];
    let stale: string | null = null;
    if (sec && sec.status === 'approved') {
      const v = sec.version ?? 0;
      const ch = state.changes;
      const why: string[] = [];
      if (ch.params > v) why.push('case parameters changed');
      if (ch.docs > v) why.push('documents or snapshot approvals changed');
      if ((ch.narrative[spec.id] ?? 0) > v) why.push('narrative edited');
      const changed = [...deps].filter((id) => (ch.fields[id] ?? 0) > v);
      const name = (id: string) => (fields[id] ? `${fields[id].label}${fields[id].period ? ` (${periodLabel(fields[id].period)})` : ''}` : id);
      if (changed.length) why.push(`values changed (${changed.slice(0, 4).map(name).join(', ')}${changed.length > 4 ? ', ...' : ''})`);
      if (why.length) stale = `Approved by ${sec.by} at version ${v}; since then ${why.join('; ')}. Needs approval again.`;
    }
    return {
      id: spec.id,
      title: spec.title,
      order: order + 1,
      applicable: !na,
      verifiedFacts,
      calculatedFacts,
      narrative,
      tables: tbls,
      sources,
      reviewerStatus: sec ? (stale ? 'draft' : sec.status) : 'draft',
      review: sec ? { status: sec.status, by: sec.by, at: sec.at, version: sec.version ?? 0, note: sec.note ?? null, stale } : null,
      fieldRefs: [...deps].sort(),
      populated: !na && hasContent && criticalMissing === 0,
      missing: na ? [`Not applicable: ${na}`] : missing,
    };
  });

  const proposed = params.proposedAmountInr ? fmtCrore(params.proposedAmountInr) : 'amount not set';
  return {
    title: `Investment Committee note: ${issuer} IPO`,
    subtitle: `Proposed QIB application of ${proposed}; appraisal as of ${fmtDate(params.appraisalDate)}`,
    template: { id: template.id, name: template.name, board: template.board, version: template.version },
    appraisalDate: params.appraisalDate,
    referenceTime: `${params.appraisalDate}T23:59:59+05:30`,
    caseVersion: state.version,
    status: state.note,
    sections,
    disclaimer: [
      state.note.status === 'approved'
        ? 'Prepared with a decision-support tool, reviewed section by section by the DCM desk and signed off by the approver named above. The tool does not make or execute any investment decision.'
        : 'Draft prepared by a decision-support tool for review by the DCM desk. It does not make or execute any investment decision.',
      'Every extracted figure cites its source document and page; calculations show their formula; drafted narrative must be reviewed before use.',
      // said only where it is true: a case built from the bank's own policy and exposure files carries no such line
      ...(docs.some((d) => /synthetic/i.test(`${d.fileName} ${d.title}`)) ? ['The Investment Policy and exposure inputs in this case are synthetic samples, not actual bank data.'] : []),
    ],
    legend: LEGEND,
  };
}

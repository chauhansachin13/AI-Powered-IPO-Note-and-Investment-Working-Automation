// The case pipeline: extraction output + review events -> reconciled fields, cross-checks,
// calculations, policy checks, exceptions and the draft IC note. Pure and deterministic: the
// same inputs and events always give the same result, in the browser and in Node.

import { detectRedFlags, type RedFlagCheck } from './redflags/detect';
import { ipoSummary } from './narrative/ipoSummary';
import type { CaseParameters, Candidate, ExceptionRecord, FieldNote, FieldRecord, MetricRecord, NoteItem, ReviewEvent, SourceDocument } from './types';
import { referenceTimeOf, resolveFields, ResolveOutput, setAsideReason } from './resolve/reconcile';
import { linkExposure } from './resolve/link';
import { deriveIndustry } from './resolve/industry';
import { anchorPriceInBand, flagDoubtful, zeroWithoutPrint } from './resolve/plausibility';
import { applySecondReadings } from './resolve/secondReading';
import { CrossCheckResult, runCrossChecks } from './resolve/crossChecks';
import { computeMetrics } from './calc/metrics';
import { evaluatePolicy, PolicyOutput, RuleConfig } from './policy/engine';
import { buildExceptions } from './exceptions/build';
import { CaseState, replay } from './review/events';
import { buildNote, IcNote } from './note/build';
import { FIELD_MAP } from './catalog/fields';

export const ENGINE_VERSION = '1.0.0';

export interface CaseData {
  caseId: string;
  title: string;
  createdAt: string;
  createdBy: string;
  docs: SourceDocument[];
  candidates: Candidate[];
  /** parse warnings and extraction notes per document */
  docNotes: Record<string, string[]>;
  /** the notes among them that explain why particular fields were left unfilled (cases built before this existed have none) */
  fieldNotes?: Record<string, FieldNote[]>;
  baseParams: CaseParameters;
  events: ReviewEvent[];
  scenarios?: { id: string; label: string; appraisalDate: string; acquisitionPrice?: number }[];
  rules?: RuleConfig[];
  /** physical page text of cited pages, for previews without the PDF */
  pageText?: Record<string, Record<number, string>>;
  /** where the web app can fetch each source file (docId -> URL), for the page viewer */
  files?: Record<string, string>;
  /** where the web app can fetch the public page texts (for page search by the language model) */
  pagesUrl?: string;
}

export interface CaseStats {
  fieldsTotal: number;
  applicable: number;
  withValue: number;
  validated: number;
  /** of the validated values, those stated by sources that do not depend on each other */
  validatedIndependent: number;
  conflictsOpen: number;
  missingCritical: number;
  missingNonCritical: number;
  lowConfidence: number;
  mandatoryCoveragePct: number;
  traceabilityPct: number;
  exceptionsOpen: number;
  exceptionsBySeverity: Record<string, number>;
  exceptionsByType: Record<string, number>;
  metricsOk: number;
  metricsTotal: number;
  reportedChecked: number;
  reportedWithin: number;
  crossChecksPassed: number;
  crossChecksRun: number;
  sectionsPopulatedPct: number;
}

export interface CaseResult {
  data: CaseData;
  /** the event log this result was computed from */
  events: ReviewEvent[];
  state: CaseState;
  params: CaseParameters;
  docs: SourceDocument[];
  resolved: ResolveOutput;
  fields: Record<string, FieldRecord>;
  checks: CrossCheckResult[];
  metrics: Record<string, MetricRecord>;
  policy: PolicyOutput;
  exceptions: ExceptionRecord[];
  /** the checks of the Red Flag Detector, each with its outcome */
  redFlags: RedFlagCheck[];
  /** the IPO in a few plain sentences */
  summary: NoteItem[];
  note: IcNote;
  stats: CaseStats;
  version: number;
  engineVersion: string;
}

const HAS_VALUE = new Set(['validated', 'single-source', 'low-confidence', 'reviewer-corrected', 'reviewer-resolved', 'analyst-input']);

export function runCase(data: CaseData, eventsOverride?: ReviewEvent[]): CaseResult {
  const events = eventsOverride ?? data.events;
  const state = replay(data.baseParams, events);
  const params = state.params;
  const docs = data.docs
    .filter((d) => !state.removedDocIds.includes(d.docId))
    .map((d) => {
      const ap = state.approvals[d.docId];
      return ap ? { ...d, approvalStatus: ap.status, approvedBy: ap.by, approvedAt: ap.at } : { ...d };
    });
  const live = new Set(docs.map((d) => d.docId));
  // the issuer's industry in the bank's classification, proposed from the offer document and the bank's book
  const docById = new Map(docs.map((d) => [d.docId, d]));
  const excluded = new Set(state.excludedDocIds);
  const refTime = referenceTimeOf(params.appraisalDate);
  const candidates = deriveIndustry(
    data.candidates.filter((c) => live.has(c.citation.docId)),
    (c) => !setAsideReason(c, docById.get(c.citation.docId), excluded, refTime),
  );
  const resolved = resolveFields({ docs, candidates, params, overrides: state.overrides, excludedDocIds: state.excludedDocIds, fieldNotes: data.fieldNotes });
  const fields = resolved.fields;
  // What the language model read for values the readers left empty: kept beside the field as a
  // suggestion, never used as its value. A reading stands only while the page it cites is a
  // public page of the case that is in use.
  for (const rd of Object.values(state.aiReadings)) {
    const f = fields[rd.fieldId];
    if (!f) continue;
    const cited = rd.citation ? docs.find((d) => d.docId === rd.citation!.docId) : null;
    if (rd.citation && (!cited || cited.confidentiality !== 'PUBLIC' || state.excludedDocIds.includes(cited.docId))) continue;
    f.aiReading = rd;
  }
  // a person's record that the documents do not disclose a value: shown while the field has none
  for (const [id, nd] of Object.entries(state.notDisclosed)) if (fields[id]?.status === 'missing') fields[id].notDisclosed = nd;
  // the blind second readings of single-source critical values, compared with the values of this
  // run: an agreement may confirm a value, a disagreement is a conflict for a person (WP4)
  applySecondReadings(fields, state.secondReadings, docs, state.excludedDocIds, resolved.periods);
  // values that rest only on doubtful readings: kept, marked low-confidence and raised for a
  // person, before the checks (a check never confirms them) and before the exposure is linked
  flagDoubtful(fields);
  zeroWithoutPrint(fields, docs);
  anchorPriceInBand(fields);
  linkExposure(fields);
  const checks = runCrossChecks(fields, resolved.periods);
  const { metrics } = computeMetrics(fields, resolved.periods, params);
  const policy = evaluatePolicy({ fields, metrics, periods: resolved.periods, params, rules: data.rules, reviewerNotes: state.ruleNotes, exposureConfirmation: state.exposureConfirmation });
  const exceptions = buildExceptions({ docs, resolved, checks, metrics, policy, state, fieldNotes: data.fieldNotes });
  const redFlags = detectRedFlags({ fields, metrics, periods: resolved.periods });
  const summary = ipoSummary({ fields, metrics, periods: resolved.periods, redFlags });
  const note = buildNote({ data, docs, params, state, fields, metrics, policy, exceptions, periods: resolved.periods, checks, redFlags, summary });
  const stats = computeStats(fields, metrics, exceptions, checks, note);
  return { data, events, state, params, docs, resolved, fields, checks, metrics, policy, exceptions, redFlags, summary, note, stats, version: state.version, engineVersion: ENGINE_VERSION };
}

function computeStats(fields: Record<string, FieldRecord>, metrics: Record<string, MetricRecord>, exceptions: ExceptionRecord[], checks: CrossCheckResult[], note: IcNote): CaseStats {
  const all = Object.values(fields);
  const applicable = all.filter((f) => f.status !== 'not-applicable');
  const mandatory = applicable.filter((f) => FIELD_MAP[f.fieldKey].mandatory !== 'optional');
  const withValue = applicable.filter((f) => HAS_VALUE.has(f.status) || f.status === 'conflict');
  const traced = withValue.filter((f) => (f.override ? !!(f.override.source || f.override.reason) : !!f.primary && (f.primary.citation.page !== null || !!f.primary.citation.locator || !!f.primary.citation.excerpt)));
  const open = exceptions.filter((e) => e.status === 'open');
  const bySev: Record<string, number> = {};
  const byType: Record<string, number> = {};
  for (const e of open) {
    bySev[e.severity] = (bySev[e.severity] ?? 0) + 1;
    byType[e.type] = (byType[e.type] ?? 0) + 1;
  }
  const ms = Object.values(metrics);
  const rep = ms.filter((m) => m.reported && m.status === 'ok' && !m.messages.some((x) => /for reference/.test(x)));
  const applicableSections = note.sections.filter((s) => s.applicable);
  return {
    fieldsTotal: all.length,
    applicable: applicable.length,
    withValue: withValue.length,
    validated: applicable.filter((f) => f.status === 'validated').length,
    validatedIndependent: applicable.filter((f) => f.status === 'validated' && f.agreement === 'independent').length,
    conflictsOpen: all.filter((f) => f.status === 'conflict').length,
    missingCritical: applicable.filter((f) => f.status === 'missing' && f.mandatory === 'critical').length,
    missingNonCritical: applicable.filter((f) => f.status === 'missing' && f.mandatory === 'non-critical').length,
    lowConfidence: applicable.filter((f) => f.status === 'low-confidence').length,
    mandatoryCoveragePct: mandatory.length ? (mandatory.filter((f) => HAS_VALUE.has(f.status) || f.status === 'conflict').length / mandatory.length) * 100 : 100,
    traceabilityPct: withValue.length ? (traced.length / withValue.length) * 100 : 100,
    exceptionsOpen: open.length,
    exceptionsBySeverity: bySev,
    exceptionsByType: byType,
    metricsOk: ms.filter((m) => m.status === 'ok').length,
    metricsTotal: ms.length,
    reportedChecked: rep.length,
    reportedWithin: rep.filter((m) => m.reported!.withinTolerance).length,
    crossChecksPassed: checks.filter((c) => c.status === 'pass').length,
    crossChecksRun: checks.filter((c) => c.status !== 'skipped').length,
    sectionsPopulatedPct: applicableSections.length ? (applicableSections.filter((s) => s.populated).length / applicableSections.length) * 100 : 100,
  };
}

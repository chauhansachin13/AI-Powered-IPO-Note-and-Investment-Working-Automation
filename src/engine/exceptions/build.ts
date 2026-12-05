// Exception report: everything a reviewer must look at before the note goes to the IC.
// Missing fields, conflicts, stale or post-dated market data, unsupported calculations,
// low-confidence values, validation failures and policy breaches. Each exception has a stable
// id so reviewer decisions (resolve, accept with rationale, reopen) survive re-runs.

import type { Citation, ComplianceRecord, ComplianceSummary, ExceptionRecord, FieldRecord, MetricRecord, Severity, SourceDocument } from '../types';
import type { CrossCheckResult } from '../resolve/crossChecks';
import type { ResolveOutput } from '../resolve/reconcile';
import { fmtValue } from '../resolve/reconcile';
import type { CaseState } from '../review/events';
import { canAccept } from '../review/events';
import { FIELD_MAP } from '../catalog/fields';

/** Metric that can stand in for a field the sources do not state. */
/** fields that the system can compute when no source states them: field key -> metric id */
export const FIELD_FALLBACK: Record<string, string> = {
  'cap.promoterPostPct': 'promoterPostPct',
  'val.mcapAtCap': 'mcapAtCap',
  'val.mcapAtFloor': 'mcapAtFloor',
  'val.peAtCap': 'peAtCap',
  'val.peAtFloor': 'peAtFloor',
  'issue.sizeAtCap': 'offerSizeAtCap',
  'issue.sizeAtFloor': 'offerSizeAtFloor',
  'anchor.amount': 'anchorAmount',
  'anchor.mfPct': 'anchorMfPct',
};

const POLICY_METRICS = new Set(['mcapAtCap', 'publicFloatPost', 'bankHoldingPct', 'industryAfter', 'groupAfter', 'issuerAfter', 'annualAfter', 'ipoBookAfter', 'directCmeAfterPct', 'aggregateCmeAfterPct', 'stopLossPrice', 'exposureAgeDays', 'proposedShares', 'proposedInvestment', 'acquisitionPrice']);

export interface ExceptionInput {
  docs: SourceDocument[];
  resolved: ResolveOutput;
  checks: CrossCheckResult[];
  metrics: Record<string, MetricRecord>;
  policy: { records: ComplianceRecord[]; summary: ComplianceSummary };
  state: CaseState;
}

function sevForField(f: FieldRecord, base: 'conflict' | 'missing' | 'low'): Severity {
  if (f.mandatory === 'critical') return base === 'missing' ? 'critical' : 'high';
  if (f.mandatory === 'non-critical') return 'medium';
  return 'low';
}

function cites(f: FieldRecord, n = 4): Citation[] {
  return f.candidates.slice(0, n).map((c) => c.citation);
}

export function buildExceptions(input: ExceptionInput): ExceptionRecord[] {
  const { resolved, metrics, policy, state, docs } = input;
  const fields = resolved.fields;
  const out: ExceptionRecord[] = [];
  const latest = resolved.periods.latestAnnual;
  const push = (e: Omit<ExceptionRecord, 'status'> & { status?: ExceptionRecord['status'] }) => {
    const acc = state.accepted[e.id];
    const rec: ExceptionRecord = { status: 'open', ...e };
    if (rec.status === 'open' && acc) {
      if (canAccept(acc.role, rec.severity)) {
        rec.status = 'accepted';
        rec.resolution = { by: acc.by, at: acc.at, rationale: acc.rationale, eventId: acc.eventId };
      } else {
        // the acceptance stays in the audit trail but does not close the exception
        rec.detail = `${rec.detail} Accepted by ${acc.by} (${acc.role}), which does not close a ${rec.severity} exception: a reviewer must accept it.`;
      }
    }
    out.push(rec);
  };

  for (const f of Object.values(fields)) {
    const def = FIELD_MAP[f.fieldKey];
    const label = `${f.label}${f.period ? ` (${f.period})` : ''}`;
    const ov = f.override;
    const resolution = ov ? { by: ov.by, at: ov.at, rationale: ov.reason, selectedValue: f.value, source: ov.source ?? null, eventId: ov.eventId } : null;
    // conflicts
    if (f.conflict && f.conflict.material && f.status !== 'not-applicable') {
      push({
        id: `conflict:${f.id}`,
        type: 'conflict',
        severity: sevForField(f, 'conflict'),
        title: `Sources disagree: ${label}`,
        detail: `${f.conflict.values.map((v) => `${fmtValue(v.value, f.unit)} (${v.sources.join(', ')})`).join(' vs ')}. ${f.conflict.explanation ?? ''}`,
        fieldId: f.id,
        citations: cites(f, 6),
        status: ov ? 'resolved' : 'open',
        resolution,
      });
    }
    // missing
    if (f.status === 'missing' || (f.status === 'analyst-input' && f.candidates.length === 0)) {
      if (def.mandatory === 'optional') continue;
      const periodic = !!f.period;
      if (def.mandatory === 'non-critical' && periodic && f.period !== latest) continue;
      const fb = FIELD_FALLBACK[f.fieldKey];
      const fbm = fb ? metrics[fb] : null;
      const computed = fbm && fbm.status === 'ok' && fbm.value !== null;
      push({
        id: `missing:${f.id}`,
        type: 'missing-field',
        severity: computed ? 'low' : def.mandatory === 'critical' ? 'critical' : 'medium',
        title: `${def.mandatory === 'critical' ? 'Critical' : 'Non-critical'} field missing: ${label}`,
        detail: computed
          ? `Not stated in any ingested source. A system calculation is available: ${fbm!.label} = ${fmtValue(fbm!.value, fbm!.unit)} (${fbm!.formula}). Not filled in automatically.`
          : `Not found in any ingested source${f.setAside?.length ? `; ${f.setAside.length} reading(s) set aside (${[...new Set(f.setAside.map((s) => s.reason))].join(', ')})` : ''}. Add a source or enter an analyst value with its source.`,
        fieldId: f.id,
        citations: [],
        status: f.status === 'analyst-input' ? 'resolved' : 'open',
        resolution: f.status === 'analyst-input' ? resolution : null,
      });
    }
    // low confidence
    // (a value that fails a cross-check gets the validation-failure exception below instead)
    if ((f.status === 'low-confidence' && f.validation.status !== 'fail') || (ov && ov.kind === 'selection' && !f.conflict && f.primary && f.primary.confidence < 0.75)) {
      push({
        id: `low-confidence:${f.id}`,
        type: 'low-confidence',
        severity: sevForField(f, 'low'),
        title: `Low-confidence value: ${label}`,
        detail: `${fmtValue(f.value, f.unit)} read with confidence ${f.primary?.confidence.toFixed(2) ?? 'n/a'} (${f.primary?.method ?? 'n/a'}) from ${f.primary?.citation.fileName ?? 'n/a'}${f.primary?.notes?.length ? `. ${f.primary.notes.join('. ')}` : ''}. Confirm or correct.`,
        fieldId: f.id,
        citations: cites(f),
        status: ov ? 'resolved' : 'open',
        resolution,
      });
    }
    // stale market data
    if (f.stale?.status === 'stale' && f.status !== 'not-applicable') {
      push({ id: `stale:${f.id}`, type: 'stale-market-data', severity: 'medium', title: `Stale market data: ${label}`, detail: f.stale.message, fieldId: f.id, citations: cites(f, 2) });
    }
    // validation failures recorded on the field
    if (f.validation.status === 'fail') {
      push({ id: `validation:${f.id}`, type: 'validation-failure', severity: f.mandatory === 'critical' ? 'high' : 'medium', title: `Value fails a cross-check: ${label}`, detail: f.validation.messages.join('; '), fieldId: f.id, citations: cites(f, 2) });
    }
  }

  // document-level: post-dated, not approved, OCR readings set aside, unreadable documents
  for (const d of docs) {
    const use = resolved.docUse[d.docId];
    if (!use) continue;
    const affected = (reason: string) =>
      Object.values(fields)
        .filter((f) => f.setAside?.some((s) => s.reason === reason && f.candidates.find((c) => c.id === s.candidateId)?.citation.docId === d.docId))
        .map((f) => f);
    if (use.setAside['post-dated']) {
      const fs = affected('post-dated');
      push({
        id: `post-dated:${d.docId}`,
        type: 'post-dated-data',
        severity: 'low',
        title: `Data after the appraisal date set aside: ${d.title}`,
        detail: `${use.setAside['post-dated']} value(s) from this source are dated ${d.dataAsOf ?? d.versionDate ?? 'later'}, after the appraisal reference time ${resolved.referenceTime}, and are not used: ${fs.slice(0, 12).map((f) => f.id).join(', ')}${fs.length > 12 ? ', ...' : ''}.`,
        citations: [],
      });
    }
    if (use.setAside['not-approved']) {
      push({
        id: `not-approved:${d.docId}`,
        type: 'source-not-approved',
        severity: 'medium',
        title: `Snapshot not approved: ${d.title}`,
        detail: `${use.setAside['not-approved']} value(s) are held until a reviewer approves this snapshot (retrieved ${d.retrievedAt ?? 'n/a'}).`,
        citations: [],
      });
    }
    if (use.setAside['ocr-outlier']) {
      const fs = affected('ocr-outlier');
      push({
        id: `ocr-set-aside:${d.docId}`,
        type: 'ocr-set-aside',
        severity: 'low',
        title: `OCR readings set aside: ${d.title}`,
        detail: fs
          .map((f) => f.setAside!.filter((s) => s.reason === 'ocr-outlier').map((s) => `${f.label}: ${s.detail}`).join('; '))
          .join(' | '),
        citations: fs.flatMap((f) => f.candidates.filter((c) => c.citation.docId === d.docId).map((c) => c.citation)).slice(0, 4),
      });
    }
  }

  // cross-check failures
  for (const c of input.checks.filter((x) => x.status === 'fail')) {
    push({
      id: `check:${c.id}`,
      type: 'validation-failure',
      severity: 'high',
      title: `Cross-check failed: ${c.label}`,
      detail: c.detail,
      fieldId: c.fieldIds[0],
      citations: c.fieldIds.flatMap((id) => (fields[id]?.primary ? [fields[id].primary!.citation] : [])),
    });
  }

  // calculations
  for (const m of Object.values(metrics)) {
    if (m.status === 'ok' || m.status === 'not-applicable') {
      if (m.status === 'ok' && m.reported && !m.reported.withinTolerance && !m.messages.some((x) => /for reference/.test(x))) {
        push({
          id: `recalc:${m.id}`,
          type: 'validation-failure',
          severity: 'medium',
          title: `Reported figure differs from recalculation: ${m.label}${m.period ? ` (${m.period})` : ''}`,
          detail: `Computed ${fmtValue(m.value, m.unit)} vs reported ${fmtValue(m.reported.value, m.unit)} (${m.reported.citation.fileName} p.${m.reported.citation.page ?? '-'}). ${m.messages.join(' ')}`,
          metricId: m.id,
          citations: [m.reported.citation],
        });
      }
      continue;
    }
    const usedByPolicy = POLICY_METRICS.has(m.key);
    push({
      id: `calc:${m.id}`,
      type: 'unsupported-calculation',
      severity: usedByPolicy ? 'high' : m.status === 'input-unresolved' ? 'medium' : 'low',
      title: `Calculation not supported: ${m.label}${m.period ? ` (${m.period})` : ''}`,
      detail: `${m.status.replace(/-/g, ' ')}: ${m.messages.join('; ')}`,
      metricId: m.id,
      citations: m.inputs.flatMap((i) => (i.citation ? [i.citation] : [])).slice(0, 3),
    });
  }

  // policy
  for (const r of policy.records) {
    if (r.status === 'fail')
      push({
        id: `policy:${r.ruleId}`,
        type: 'policy-breach',
        severity: r.mandatory ? 'critical' : 'high',
        title: `Policy breach: ${r.rule} (${r.clause})`,
        detail: `${r.threshold}. Actual: ${r.actual}. ${r.reasons.join(' ')}`,
        ruleId: r.ruleId,
        citations: r.inputs.flatMap((i) => (i.citation ? [i.citation] : [])).slice(0, 4),
      });
    if (r.status === 'manual-review')
      push({
        id: `policy-review:${r.ruleId}`,
        type: 'policy-uncertain',
        severity: r.mandatory ? 'high' : 'medium',
        title: `Policy check needs manual review: ${r.rule} (${r.clause})`,
        detail: r.reasons.join(' '),
        ruleId: r.ruleId,
        citations: r.inputs.flatMap((i) => (i.citation ? [i.citation] : [])).slice(0, 4),
      });
  }
  for (const b of policy.summary.blockReasons.filter((x) => /policy|version|effective/i.test(x) && !/manual review/i.test(x)))
    push({ id: `policy-doc:${b.slice(0, 40)}`, type: 'policy-uncertain', severity: 'critical', title: 'Investment Policy not confirmed', detail: b, citations: [] });

  const order: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };
  return out.sort((a, b) => (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1) || order[a.severity] - order[b.severity] || a.id.localeCompare(b.id));
}

export const EXCEPTION_TYPE_LABELS: Record<ExceptionRecord['type'], string> = {
  'missing-field': 'Missing field',
  conflict: 'Conflict',
  'stale-market-data': 'Stale market data',
  'post-dated-data': 'Post-dated data',
  'unsupported-calculation': 'Unsupported calculation',
  'low-confidence': 'Low confidence',
  'policy-breach': 'Policy breach',
  'policy-uncertain': 'Policy uncertain',
  'validation-failure': 'Validation failure',
  'source-not-approved': 'Source not approved',
  'ocr-set-aside': 'OCR reading set aside',
};

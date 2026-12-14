// Exception report: everything a reviewer must look at before the note goes to the IC.
// Missing fields, conflicts, stale or post-dated market data, unsupported calculations,
// low-confidence values, validation failures and policy breaches. Each exception has a stable
// id so reviewer decisions (resolve, accept with rationale, reopen) survive re-runs.

import type { AiReading, Candidate, Citation, ComplianceRecord, ComplianceSummary, ExceptionRecord, FieldNote, FieldRecord, MetricRecord, Severity, SourceDocument, Unit } from '../types';
import type { CrossCheckResult } from '../resolve/crossChecks';
import type { ResolveOutput } from '../resolve/reconcile';
import { fmtValue } from '../resolve/reconcile';
import type { CaseState, DeclinedReading } from '../review/events';
import { canAccept } from '../review/events';
import { FIELD_MAP } from '../catalog/fields';
import { periodName } from '../catalog/periods';
import { METHOD_WORDS, SET_ASIDE_WORDS } from '../catalog/words';
import { fmtDate, fmtDateTime } from '../util/dates';
import { lcFirst, plural, sentences } from '../util/text';

/**
 * The detail of a missing value, with what the language model read for it. A reading that passed
 * every check is named as a suggestion that waits for a person; one that failed is shown with the
 * model's answer and the check it failed, so that the person reading the page knows what to look at.
 * A reading a person accepted and a reviewer then turned down is named with both decisions.
 */
export function withReading(detail: string, rd: AiReading | null, unit: Unit, declined: readonly DeclinedReading[] = []): string {
  const text = readingText(detail, rd, unit);
  if (!declined.length) return text;
  const byDecision = new Map<string, DeclinedReading[]>();
  for (const d of declined) byDecision.set(d.eventId, [...(byDecision.get(d.eventId) ?? []), d]);
  return sentences([
    text,
    ...[...byDecision.values()].flatMap(([d, ...again]) => {
      const c = d.reading.citation;
      const at = c ? ` (${c.fileName}${c.page ? `, page ${c.page}` : ''})` : '';
      return [
        `An AI reading of ${fmtValue(d.reading.value, unit)}${at} was ${d.acceptedBy ? `accepted by ${d.acceptedBy} and then ` : ''}turned down by ${d.by}: ${d.reason}`,
        again.length === 1 ? 'A later AI search read the same value again' : again.length > 1 ? `Later AI searches read the same value ${again.length} more times` : null,
        'It is not offered again',
      ];
    }),
  ]);
}

function readingText(detail: string, rd: AiReading | null, unit: Unit): string {
  if (!rd) return detail;
  const at = rd.citation ? `${rd.citation.fileName}${rd.citation.page ? `, page ${rd.citation.page}` : ''}` : '';
  if (rd.outcome === 'checked') {
    const quote = (rd.citation?.excerpt ?? '').replace(/\s+/g, ' ').trim();
    return sentences([
      detail,
      `AI reading, checked: ${fmtValue(rd.value, unit)}${at ? ` (${at}${quote ? `: "${quote.length > 160 ? `${quote.slice(0, 157)}...` : quote}"` : ''})` : ''}`,
      'It is a suggestion and is not used until a person accepts it',
    ]);
  }
  if (rd.outcome === 'failed-check') {
    const failed = rd.checks.filter((c) => !c.ok).map((c) => c.text);
    const said = [rd.answer.value, rd.answer.unit && !/^none$/i.test(rd.answer.unit) ? rd.answer.unit : null].filter(Boolean).join(' ');
    return sentences([
      detail,
      `An AI reading was made and is not offered, because it failed a check. The model's answer: ${said || 'none'}${at ? ` (${at})` : ''}`,
      failed.length ? `Failed: ${failed.join('; ')}` : null,
      'Read the page, and enter the value by hand if it is right',
    ]);
  }
  return sentences([detail, `An AI search of ${plural(rd.pages.length, 'public page')} did not find it either`]);
}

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
  'val.peerPeAvg': 'peerPeAvgComputed',
};

const POLICY_METRICS = new Set(['mcapAtCap', 'publicFloatPost', 'bankHoldingPct', 'industryAfter', 'groupAfter', 'issuerAfter', 'annualAfter', 'ipoBookAfter', 'directCmeAfterPct', 'aggregateCmeAfterPct', 'stopLossPrice', 'exposureAgeDays', 'proposedShares', 'proposedInvestment', 'acquisitionPrice']);

export interface ExceptionInput {
  docs: SourceDocument[];
  resolved: ResolveOutput;
  checks: CrossCheckResult[];
  metrics: Record<string, MetricRecord>;
  policy: { records: ComplianceRecord[]; summary: ComplianceSummary };
  state: CaseState;
  /** document notes that explain why particular fields were left unfilled, per document */
  fieldNotes?: Record<string, FieldNote[]>;
}

function sevForField(f: FieldRecord, base: 'conflict' | 'missing' | 'low'): Severity {
  if (f.mandatory === 'critical') return base === 'missing' ? 'critical' : 'high';
  if (f.mandatory === 'non-critical') return 'medium';
  return 'low';
}

function cites(f: FieldRecord, n = 4): Citation[] {
  return f.candidates.slice(0, n).map((c) => c.citation);
}

/** Measures an issuer defines in its own KPI notes, so a reported figure may follow another formula. */
const ISSUER_DEFINED = new Set<MetricRecord['category']>(['growth', 'profitability', 'leverage', 'returns', 'liquidity', 'efficiency']);

const CALC_STATUS_WORDS: Record<string, string> = {
  'missing-input': 'An input is missing',
  'input-unresolved': 'An input is still in conflict',
  'div-by-zero': 'The base of the ratio is zero',
  'negative-denominator': 'The base of the ratio is negative, so the result would not mean anything',
  'non-comparable-period': 'The periods are not comparable',
};

export function buildExceptions(input: ExceptionInput): ExceptionRecord[] {
  const { resolved, metrics, policy, state, docs } = input;
  const fields = resolved.fields;
  const out: ExceptionRecord[] = [];
  const latest = resolved.periods.latestAnnual;
  // the notes of documents still in the case about a field, one sentence group per document
  const notesFor = (key: string) =>
    docs.flatMap((d) => {
      const texts = (input.fieldNotes?.[d.docId] ?? []).filter((n) => n.keys.includes(key)).map((n) => n.text.trim().replace(/[.;,\s]+$/, ''));
      return texts.length ? [`${d.fileName}: ${texts.join('. ')}`] : [];
    });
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
    const label = `${f.label}${f.period ? ` (${periodName(f.period)})` : ''}`;
    const ov = f.override;
    const resolution = ov ? { by: ov.by, at: ov.at, rationale: ov.reason, selectedValue: f.value, source: ov.source ?? null, eventId: ov.eventId } : null;
    // a blind second reading of the same page that agrees: said in the exception, never acted on
    const secondAgrees = f.secondReading?.result === 'agrees' ? [`A second reading of the same page agrees (${f.secondReading.text.replace(/ agrees:.*$/, '').replace(/^A second reading /, '')})`] : [];
    // conflicts
    if (f.conflict && f.conflict.material && f.status !== 'not-applicable') {
      push({
        id: `conflict:${f.id}`,
        type: 'conflict',
        severity: sevForField(f, 'conflict'),
        title: `Sources disagree: ${label}`,
        detail: sentences([f.conflict.values.map((v) => `${fmtValue(v.value, f.unit)} (${v.sources.join(', ')})`).join(' vs '), f.conflict.explanation]),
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
      // a ratio on a negative base (a P/E on a loss per share): nothing to find, nothing to work out
      const meaningless = fbm && fbm.status === 'negative-denominator' ? fbm.messages.find((m) => /is negative/.test(m)) ?? null : null;
      const unread = notesFor(f.fieldKey);
      // what the language model read for the gap: a checked reading waits for a person, a failed one is shown with its answer
      const reading = f.status === 'missing' ? f.aiReading ?? null : null;
      // and what a reviewer turned down: a reading accepted, then reopened
      const declined = f.status === 'missing' ? state.declinedReadings[f.id] ?? [] : [];
      // a person's record that the documents do not disclose the value: it closes the exception
      // when that person may accept one of this severity (a critical one: a reviewer)
      const nd = f.status === 'missing' ? f.notDisclosed ?? null : null;
      const severity = computed || meaningless ? 'low' : def.mandatory === 'critical' ? 'critical' : 'medium';
      const ndCloses = !!nd && canAccept(nd.role, severity);
      push({
        id: `missing:${f.id}`,
        type: 'missing-field',
        severity,
        title: `${def.mandatory === 'critical' ? 'Critical' : 'Non-critical'} field missing: ${label}`,
        detail: (nd ? `Recorded as not disclosed in the documents by ${nd.by} (pages checked: ${nd.pages}): ${nd.reason}.${ndCloses ? '' : ` A reviewer accepts this exception to confirm the record.`} ` : '') + withReading(
          computed
          ? `Not stated in any ingested source. A system calculation is available: ${fbm!.label} = ${fmtValue(fbm!.value, fbm!.unit)} (${fbm!.formula}). Not filled in automatically.`
          : meaningless
            ? `Not stated in any ingested source, and not worked out (${fbm!.formula}): ${meaningless}.`
            : unread.length
            ? sentences(['A reading was seen but not used', ...unread, 'Check the page, then enter an analyst value with its source'])
            : `Not found in any ingested source${f.setAside?.length ? `; ${plural(f.setAside.length, 'reading')} set aside (${[...new Set(f.setAside.map((s) => lcFirst(SET_ASIDE_WORDS[s.reason])))].join(', ')})` : ''}. Add a source or enter an analyst value with its source.`,
          reading,
          f.unit,
          declined,
        ),
        fieldId: f.id,
        // a page is cited only for a value a person accepted: a reading's page is named in the detail
        // text alone, so recording readings leaves the note and its exceptions table as they were
        citations: f.status === 'analyst-input' && ov?.citation ? [ov.citation] : [],
        status: f.status === 'analyst-input' ? 'resolved' : ndCloses ? 'accepted' : 'open',
        resolution: f.status === 'analyst-input' ? resolution : ndCloses ? { by: nd!.by, at: nd!.at, rationale: `Not disclosed in the documents (pages checked: ${nd!.pages}): ${nd!.reason}`, eventId: nd!.eventId } : null,
      });
    }
    // implausible: every reading behind the value is doubted, or a rule on the value doubts it
    if (f.flags?.length && !ov) {
      const ids = new Set(f.flags.flatMap((x) => x.candidateIds));
      push({
        id: `implausible:${f.id}`,
        type: 'implausible-value',
        severity: sevForField(f, 'low'),
        title: `Check this value: ${label}`,
        detail: sentences([
          ...f.flags.map((x) => x.text),
          ...secondAgrees,
          'The value is kept and marked low-confidence. Confirm it against the page, correct it, or accept this exception with a reason',
        ]),
        fieldId: f.id,
        citations: f.candidates.filter((c) => ids.has(c.id)).slice(0, 4).map((c) => c.citation),
      });
    }
    // a second reading of the page image that disagrees, with no check to tell the two values apart
    if (f.secondReading?.effect === 'unconfirmed' && !ov) {
      const rd = f.secondReading.reading;
      push({
        id: `second-reading:${f.id}`,
        type: 'second-reading-unconfirmed',
        severity: 'medium',
        title: `Check this value against the page: ${label}`,
        detail: sentences([
          `A second reading of the page image (${rd.page.docId === f.primary?.citation.docId ? f.primary.citation.fileName : rd.page.docId} p.${rd.page.page}) reads ${fmtValue(rd.value, f.unit)}; the engine read ${fmtValue(f.value, f.unit)}; no check could confirm either value`,
          ...(rd.quote ? [`The words next to the figure, as read from the image: "${rd.quote.replace(/\s+/g, ' ').trim().slice(0, 200)}"`] : []),
          'Look at the page, then confirm or correct the value, or accept this exception with a reason',
        ]),
        fieldId: f.id,
        // only the engine's readings: the AI's reading is not cited until a person accepts it
        citations: cites(f),
      });
    }
    // low confidence
    // (a value that fails a cross-check gets the validation-failure exception below instead, and a
    // flagged value the implausible-value exception above)
    if ((f.status === 'low-confidence' && f.validation.status !== 'fail' && !f.flags?.length) || (ov && ov.kind === 'selection' && !f.conflict && f.primary && f.primary.confidence < 0.75)) {
      push({
        id: `low-confidence:${f.id}`,
        type: 'low-confidence',
        severity: sevForField(f, 'low'),
        title: `Low-confidence value: ${label}`,
        detail: sentences([
          f.primary
            ? `${fmtValue(f.value, f.unit)} read with confidence ${f.primary.confidence.toFixed(2)} (${METHOD_WORDS[f.primary.method] ?? f.primary.method}) from ${f.primary.citation.fileName}`
            : `${fmtValue(f.value, f.unit)} has no reading behind it`,
          ...(f.primary?.notes ?? []),
          ...secondAgrees,
          'Confirm or correct',
        ]),
        fieldId: f.id,
        citations: cites(f),
        status: ov ? 'resolved' : 'open',
        resolution,
      });
    }
    // stale market data
    if (f.stale?.status === 'stale' && f.status !== 'not-applicable') {
      push({ id: `stale:${f.id}`, type: 'stale-market-data', severity: 'medium', title: `Stale market data: ${label}`, detail: sentences([f.stale.message]), fieldId: f.id, citations: cites(f, 2) });
    }
    // validation failures recorded on the field
    if (f.validation.status === 'fail') {
      push({ id: `validation:${f.id}`, type: 'validation-failure', severity: f.mandatory === 'critical' ? 'high' : 'medium', title: `Value fails a cross-check: ${label}`, detail: sentences(f.validation.messages), fieldId: f.id, citations: cites(f, 2) });
    }
  }

  // a chapter a reader asked for that the document's chapter map does not have: one exception per
  // chapter, with what was read in its place and the values that came from there
  for (const d of docs) {
    for (const lost of d.sectionMap?.notFound ?? []) {
      const mine = (c: Candidate | null | undefined) => !!c && c.citation.docId === d.docId && c.chapterNotFound === lost.name;
      const readThere = Object.values(fields).filter((f) => f.candidates.some(mine));
      const used = readThere.filter((f) => mine(f.primary));
      // readings that disagreed with one made in its own chapter: set aside by the reconciler
      const aside = readThere.flatMap((f) => (f.setAside ?? []).filter((s) => s.reason === 'chapter-not-found' && mine(f.candidates.find((c) => c.id === s.candidateId))).map((s) => `${f.label}${f.period ? ` (${periodName(f.period)})` : ''}: ${s.detail}`));
      const where =
        lost.searched === 'heading'
          ? `A heading of that name stands on page ${lost.page}, and the pages under it were read in its place`
          : 'No heading of that name was found either, so the whole document was searched in its place';
      const names = (fs: FieldRecord[]) => {
        const labels = [...new Set(fs.map((f) => f.label))];
        return `${labels.slice(0, 8).join(', ')}${labels.length > 8 ? ` and ${labels.length - 8} more` : ''}`;
      };
      push({
        id: `section-not-found:${d.docId}:${lost.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        type: 'section-not-found',
        severity: 'medium',
        title: `Section not found: ${lost.name}`,
        detail: sentences([
          `The chapter "${lost.name}" is not in the chapter map of ${d.fileName} (its contents list, bookmarks and page headings do not give it)`,
          where,
          readThere.length
            ? `${plural(readThere.length, 'value')} ${readThere.length === 1 ? 'was' : 'were'} read that way, at low confidence${used.length ? `, and ${used.length === readThere.length ? (used.length === 1 ? 'it is' : 'all are') : `${used.length} of them are`} in use` : ''}: ${names(readThere)}. Check ${readThere.length === 1 ? 'it' : 'them'} on the page`
            : 'Nothing was read that way: the values this chapter gives are missing unless another source states them',
          ...(aside.length
            ? [`${plural(aside.length, 'reading')} made that way ${aside.length === 1 ? 'was' : 'were'} set aside, against a reading made in its own chapter: ${aside.slice(0, 6).join('; ')}${aside.length > 6 ? `; and ${aside.length - 6} more` : ''}`]
            : []),
        ]),
        citations: readThere.flatMap((f) => f.candidates.filter(mine).map((c) => c.citation)).slice(0, 4),
      });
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
        detail: (() => {
          const n = use.setAside['post-dated'];
          const when = d.dataAsOf ? (/T/.test(d.dataAsOf) ? fmtDateTime(d.dataAsOf) : fmtDate(d.dataAsOf)) : d.versionDate ? fmtDate(d.versionDate) : 'later';
          const names = fs.slice(0, 8).map((f) => `${f.label}${f.period ? ` (${periodName(f.period)})` : ''}`);
          return `${plural(n, 'value')} from this source ${n === 1 ? 'is' : 'are'} dated ${when}, after the appraisal reference time (${fmtDateTime(resolved.referenceTime)}), and ${n === 1 ? 'is' : 'are'} not used: ${names.join(', ')}${fs.length > names.length ? ` and ${fs.length - names.length} more` : ''}.`;
        })(),
        citations: [],
      });
    }
    if (use.setAside['not-approved']) {
      push({
        id: `not-approved:${d.docId}`,
        type: 'source-not-approved',
        severity: 'medium',
        title: `Snapshot not approved: ${d.title}`,
        detail: `${plural(use.setAside['not-approved'], 'value')} ${use.setAside['not-approved'] === 1 ? 'is' : 'are'} held until a reviewer approves this snapshot (retrieved ${d.retrievedAt ? fmtDateTime(d.retrievedAt) : 'at a time that was not recorded'}).`,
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
        detail: sentences(fs.flatMap((f) => f.setAside!.filter((s) => s.reason === 'ocr-outlier').map((s) => `${f.label}: ${s.detail}`))),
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
      detail: sentences([c.detail]),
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
          title: `Reported figure differs from recalculation: ${m.label}${m.period ? ` (${periodName(m.period)})` : ''}`,
          detail: sentences([
            `Computed ${fmtValue(m.value, m.unit)} vs reported ${fmtValue(m.reported.value, m.unit)} (${m.reported.citation.fileName}${m.reported.citation.page ? ` p.${m.reported.citation.page}` : ''})`,
            ...m.messages,
            ISSUER_DEFINED.has(m.category) ? `The issuer may define this measure differently from the formula used here (${m.formula}); check its definition in the offer document before accepting` : null,
          ]),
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
      title: `Calculation not supported: ${m.label}${m.period ? ` (${periodName(m.period)})` : ''}`,
      // the messages say what is missing or why the result would mean nothing; the status alone is the fallback
      detail: sentences(m.messages.length ? m.messages : [CALC_STATUS_WORDS[m.status] ?? m.status.replace(/-/g, ' ')]),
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
        detail: sentences([r.threshold, `Actual: ${r.actual}`, ...r.reasons]),
        ruleId: r.ruleId,
        citations: r.inputs.flatMap((i) => (i.citation ? [i.citation] : [])).slice(0, 4),
      });
    if (r.status === 'manual-review')
      push({
        id: `policy-review:${r.ruleId}`,
        type: 'policy-uncertain',
        severity: r.mandatory ? 'high' : 'medium',
        title: `Policy check needs manual review: ${r.rule} (${r.clause})`,
        detail: sentences(r.reasons),
        ruleId: r.ruleId,
        citations: r.inputs.flatMap((i) => (i.citation ? [i.citation] : [])).slice(0, 4),
      });
  }
  for (const b of policy.summary.blockReasons.filter((x) => /policy|version|effective/i.test(x) && !/manual review/i.test(x)))
    push({ id: `policy-doc:${b.slice(0, 40)}`, type: 'policy-uncertain', severity: 'critical', title: 'Investment Policy not confirmed', detail: sentences([b]), citations: [] });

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
  'section-not-found': 'Section not found',
  'implausible-value': 'Implausible value',
  'second-reading-unconfirmed': 'Second reading unconfirmed',
};

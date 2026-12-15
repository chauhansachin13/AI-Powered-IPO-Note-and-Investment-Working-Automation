// Two versions of a case side by side (WP12). Each version is the case rebuilt from the events up
// to it (runCase with the event log cut there), so the comparison needs no stored copy of either:
//   - the values and calculations that differ, each with the events between the two versions
//     that set it (who, when, what kind of action and the reason given), or, where no event names
//     it, the events between them that change the whole case (a document removed, a snapshot
//     approved, a parameter changed, AI readings recorded);
//   - the note sections whose approval differs, and the note's own status;
//   - the policy outcome in each version, and the rules whose status differs.

import type { CaseResult } from '../pipeline';
import { AccessIndex, canSee, maskText } from '../security/access';
import type { ComplianceStatus, FieldValue, ReviewEvent, ReviewEventType, Unit } from '../types';
import { fmtValue } from '../resolve/reconcile';

/** An event that set a value or changed the case, as the comparison names it. */
export interface ComparedEvent {
  eventId: string;
  version: number;
  type: ReviewEventType;
  at: string;
  by: string;
  role: string;
  reason: string | null;
}

export interface ValueChange {
  /** field or calculation id */
  id: string;
  kind: 'value' | 'calculation';
  label: string;
  before: string;
  after: string;
  statusBefore: string;
  statusAfter: string;
  /** the events between the two versions that named this value */
  events: ComparedEvent[];
  /** true when no event named it: it changed through the events that change the whole case */
  byCaseEvents: boolean;
}

export interface SectionChange {
  id: string;
  title: string;
  before: string;
  after: string;
  by: string | null;
  reason: string | null;
  /** the event that set the later status */
  eventId: string | null;
}

export interface RuleChange {
  ruleId: string;
  rule: string;
  before: ComplianceStatus | 'not tested';
  after: ComplianceStatus | 'not tested';
}

export interface VersionComparison {
  from: number;
  to: number;
  values: ValueChange[];
  /** the events between the two versions that change the whole case, for the values no event names */
  caseEvents: ComparedEvent[];
  sections: SectionChange[];
  note: { before: string; after: string };
  policy: {
    before: { outcome: string; counts: Record<ComplianceStatus, number> };
    after: { outcome: string; counts: Record<ComplianceStatus, number> };
    rules: RuleChange[];
  };
}

/** Events that change values without naming one: they act on documents, snapshots, parameters or many fields at once. */
const CASE_WIDE: ReadonlySet<ReviewEventType> = new Set<ReviewEventType>([
  'document-ingested',
  'document-removed',
  'snapshot-approved',
  'snapshot-rejected',
  'parameter-changed',
  'pipeline-run',
  'ai-readings-recorded',
  'second-readings-recorded',
  'exposure-confirmed',
]);

const named = (e: ReviewEvent): ComparedEvent => ({ eventId: e.id, version: e.version, type: e.type, at: e.at, by: e.actor.name, role: e.actor.role, reason: e.reason ?? null });

const show = (v: FieldValue | undefined, unit: Unit): string => (v === null || v === undefined ? 'no value' : Array.isArray(v) || typeof v !== 'object' ? fmtValue(v, unit) : JSON.stringify(v));
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The events after version `from` up to version `to`. */
function between(events: ReviewEvent[], from: number, to: number): ReviewEvent[] {
  return events.filter((e) => e.version > from && e.version <= to).sort((a, b) => a.seq - b.seq);
}

/**
 * The comparison of two versions of the same case, `a` the earlier. `events` is the case's whole
 * event log (the later version's log holds every event of the earlier one).
 */
export function compareVersions(a: CaseResult, b: CaseResult, events: ReviewEvent[] = b.events): VersionComparison {
  if (a.version > b.version) throw new Error(`Version ${a.version} is later than version ${b.version}: give the earlier version first`);
  const range = between(events, a.version, b.version);
  const caseEvents = range.filter((e) => CASE_WIDE.has(e.type)).map(named);
  const naming = (id: string) => range.filter((e) => e.target?.id === id && !CASE_WIDE.has(e.type)).map(named);

  const values: ValueChange[] = [];
  for (const id of new Set([...Object.keys(a.fields), ...Object.keys(b.fields)])) {
    const x = a.fields[id];
    const y = b.fields[id];
    if (same(x?.value, y?.value) && x?.status === y?.status) continue;
    const unit = (y ?? x)!.unit;
    const ev = naming(id);
    values.push({
      id,
      kind: 'value',
      label: (y ?? x)!.label + ((y ?? x)!.period ? ` (${(y ?? x)!.period})` : ''),
      before: show(x?.value, unit),
      after: show(y?.value, unit),
      statusBefore: x?.status ?? 'not in this version',
      statusAfter: y?.status ?? 'not in this version',
      events: ev,
      byCaseEvents: !ev.length,
    });
  }
  for (const id of new Set([...Object.keys(a.metrics), ...Object.keys(b.metrics)])) {
    const x = a.metrics[id];
    const y = b.metrics[id];
    if (same(x?.value, y?.value)) continue;
    const m = (y ?? x)!;
    const ev = naming(id);
    values.push({
      id,
      kind: 'calculation',
      label: m.label + (m.period ? ` (${m.period})` : ''),
      before: show(x?.value, m.unit),
      after: show(y?.value, m.unit),
      statusBefore: x ? (x.value === null ? 'not computed' : 'computed') : 'not in this version',
      statusAfter: y ? (y.value === null ? 'not computed' : 'computed') : 'not in this version',
      events: ev,
      byCaseEvents: !ev.length,
    });
  }

  const sectionStatus = (r: CaseResult, id: string) => r.state.sections[id]?.status ?? 'not reviewed';
  const sections: SectionChange[] = [];
  for (const s of b.note.sections) {
    const before = sectionStatus(a, s.id);
    const after = sectionStatus(b, s.id);
    if (before === after && a.state.sections[s.id]?.version === b.state.sections[s.id]?.version) continue;
    const last = [...range].reverse().find((e) => e.target?.kind === 'section' && e.target.id === s.id);
    sections.push({ id: s.id, title: s.title, before, after, by: last?.actor.name ?? null, reason: last?.reason ?? null, eventId: last?.id ?? null });
  }

  const status = (r: CaseResult) => new Map(r.policy.records.map((x) => [x.ruleId, x] as const));
  const pa = status(a);
  const pb = status(b);
  const rules: RuleChange[] = [];
  for (const id of new Set([...pa.keys(), ...pb.keys()])) {
    const x = pa.get(id);
    const y = pb.get(id);
    if (x?.status === y?.status) continue;
    rules.push({ ruleId: id, rule: (y ?? x)!.rule, before: x?.status ?? 'not tested', after: y?.status ?? 'not tested' });
  }

  return {
    from: a.version,
    to: b.version,
    values,
    caseEvents,
    sections,
    note: { before: a.state.note.status, after: b.state.note.status },
    policy: {
      before: { outcome: a.policy.summary.indicativeOutcome, counts: a.policy.summary.counts },
      after: { outcome: b.policy.summary.indicativeOutcome, counts: b.policy.summary.counts },
      rules,
    },
  };
}

/**
 * The comparison as a person of `role` may see it, with the masks of the audit export: a value or
 * calculation above the role's clearance shows neither figure, an event's reason above it is
 * withheld, and the policy outcome and rule statuses need CONFIDENTIAL.
 */
export function maskComparison(c: VersionComparison, result: CaseResult, role: Parameters<typeof canSee>[0]): VersionComparison {
  const idx = new AccessIndex(result);
  const byId = new Map(result.events.map((e) => [e.id, e] as const));
  const reason = (id: string | null, r: string | null) => {
    const e = id ? byId.get(id) : undefined;
    if (!e || r === null) return r;
    const lvl = idx.event(e);
    return canSee(role, lvl) ? r : maskText(lvl);
  };
  const ev = (x: ComparedEvent): ComparedEvent => ({ ...x, reason: reason(x.eventId, x.reason) });
  const policyLevel = 'CONFIDENTIAL' as const;
  const seePolicy = canSee(role, policyLevel);
  return {
    ...c,
    values: c.values.map((v) => {
      const lvl = v.kind === 'value' ? idx.field(v.id) : idx.metric(v.id);
      const visible = canSee(role, lvl);
      return { ...v, before: visible ? v.before : maskText(lvl), after: visible ? v.after : maskText(lvl), events: v.events.map(ev) };
    }),
    caseEvents: c.caseEvents.map(ev),
    sections: c.sections.map((x) => ({ ...x, reason: reason(x.eventId, x.reason) })),
    policy: seePolicy
      ? c.policy
      : {
          before: { outcome: maskText(policyLevel), counts: c.policy.before.counts },
          after: { outcome: maskText(policyLevel), counts: c.policy.after.counts },
          rules: [],
        },
  };
}

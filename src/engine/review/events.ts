// Event-sourced review workflow. The case state (overrides, approvals, accepted exceptions,
// section sign-off, narrative edits, parameters) is never edited in place: every action is an
// append-only event, and the state is rebuilt by replaying events. Sources are immutable and
// identified by checksum, so regenerating outputs never overwrites a source.

import type { AiReading, CaseParameters, Citation, ExposureConfirmation, FieldValue, NotDisclosed, Override, ReviewEvent, ReviewEventType, Role, SecondReading, User } from '../types';

export const DEMO_USERS: User[] = [
  { id: 'u-priya', name: 'Priya Sharma', role: 'analyst' },
  { id: 'u-rahul', name: 'Rahul Verma', role: 'reviewer' },
  { id: 'u-anita', name: 'Anita Rao', role: 'approver' },
  { id: 'u-audit', name: 'Internal Audit', role: 'auditor' },
  { id: 'u-view', name: 'Business viewer', role: 'viewer' },
];

/** What each role may do. Viewers and auditors are read-only. */
export const PERMISSIONS: Record<Role, ReviewEventType[]> = {
  analyst: ['document-ingested', 'document-removed', 'pipeline-run', 'field-corrected', 'conflict-resolved', 'analyst-input', 'ai-readings-recorded', 'second-readings-recorded', 'parameter-changed', 'comment-added', 'exception-accepted', 'outputs-generated', 'export', 'narrative-edited', 'note-submitted', 'field-not-disclosed', 'exposure-confirmed', 'ai-reading-rejected'],
  reviewer: ['snapshot-approved', 'snapshot-rejected', 'field-corrected', 'conflict-resolved', 'ai-readings-recorded', 'second-readings-recorded', 'exception-accepted', 'exception-reopened', 'comment-added', 'section-approved', 'section-returned', 'note-returned', 'outputs-generated', 'export', 'document-removed', 'pipeline-run', 'field-not-disclosed', 'exposure-confirmed'],
  approver: ['note-approved', 'note-returned', 'comment-added', 'export', 'outputs-generated'],
  auditor: ['export'],
  viewer: [],
};

export function can(role: Role, type: ReviewEventType): boolean {
  return PERMISSIONS[role].includes(type);
}

/**
 * Maker-checker for exceptions: a critical exception (a policy breach, a missing critical value) is
 * accepted by a reviewer, never by the analyst who prepares the case. Anything else either may accept.
 */
export function canAccept(role: Role | 'system', severity: string): boolean {
  if (role === 'system' || !can(role, 'exception-accepted')) return false;
  return severity !== 'critical' || role === 'reviewer';
}

/**
 * A checked AI reading a person turned down: one whose value was accepted and then removed by a
 * reviewer reopening it, or one rejected before it was accepted ("ai-reading-rejected"). It is kept
 * for the record and never offered again; a later checked reading of the same value is kept here
 * too, with the same decision, and is not offered either.
 */
export interface DeclinedReading {
  reading: AiReading;
  /** who accepted the value, and when; null for a later reading of a value already turned down */
  acceptedBy: string | null;
  acceptedAt: string | null;
  /** the reviewer who turned it down, when and why: the reopening event */
  by: string;
  at: string;
  reason: string;
  eventId: string;
}

export interface CaseState {
  params: CaseParameters;
  overrides: Record<string, Override>;
  approvals: Record<string, { status: 'approved' | 'rejected'; by: string; at: string; note?: string | null }>;
  excludedDocIds: string[];
  removedDocIds: string[];
  /** `record`: for a gap, the "not disclosed" record that stood when it was accepted, if one did */
  accepted: Record<string, { by: string; role: Role | 'system'; at: string; rationale: string; eventId: string; record?: string }>;
  sections: Record<string, { status: 'approved' | 'returned'; by: string; at: string; note?: string | null; version: number }>;
  /** saved narrative per section; `ai` names the model when the text started as an AI draft */
  narrative: Record<string, { text: string; by: string; at: string; eventId: string; ai?: string | null }>;
  comments: { id: string; target: string | null; text: string; by: string; at: string }[];
  ruleNotes: Record<string, string>;
  /** the latest reading of the language model per field ("Fill gaps with AI"): suggestions, never values in use; a later answer that is not checked does not replace a checked one */
  aiReadings: Record<string, AiReading>;
  /** per field, the readings turned down on reopening (DeclinedReading), oldest first */
  declinedReadings: Record<string, DeclinedReading[]>;
  /**
   * The latest blind second reading per field (WP4). The pipeline compares it with the value in use
   * on every run; it is never a value in use itself.
   */
  secondReadings: Record<string, SecondReading>;
  /** per field, the second readings whose accepted value a reviewer removed on reopening, oldest first: never applied again */
  declinedSecondReadings: Record<string, { reading: SecondReading; by: string; at: string; reason: string; eventId: string }[]>;
  /** per field, a person's record that the documents do not disclose the value */
  notDisclosed: Record<string, NotDisclosed>;
  /** the latest record that the exposure figures are current on a date (or null once withdrawn) */
  exposureConfirmation: ExposureConfirmation | null;
  note: { status: 'draft' | 'submitted' | 'approved' | 'returned'; by?: string; at?: string; comment?: string | null; version?: number };
  /** case version at which each input last changed, so an approval given earlier can be shown as out of date */
  changes: { fields: Record<string, number>; params: number; docs: number; narrative: Record<string, number> };
  version: number;
}

export function initialState(params: CaseParameters): CaseState {
  return {
    params: { ...params },
    overrides: {},
    approvals: {},
    excludedDocIds: [],
    removedDocIds: [],
    accepted: {},
    sections: {},
    narrative: {},
    comments: [],
    ruleNotes: {},
    aiReadings: {},
    declinedReadings: {},
    secondReadings: {},
    declinedSecondReadings: {},
    notDisclosed: {},
    exposureConfirmation: null,
    note: { status: 'draft' },
    changes: { fields: {}, params: 0, docs: 0, narrative: {} },
    version: 0,
  };
}

/** Rebuild case state from the event log, in sequence order. */
export function replay(params: CaseParameters, events: ReviewEvent[]): CaseState {
  const s = initialState(params);
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) apply(s, e);
  return s;
}

/** The same value: numbers to within rounding, anything else as written. */
function sameValue(a: FieldValue, b: FieldValue): boolean {
  // within the rounding of the arithmetic only: a rupee on an amount of crores is another value
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 1e-13 * Math.max(1, Math.abs(a), Math.abs(b));
  return JSON.stringify(a) === JSON.stringify(b);
}

const CHANGES: ReviewEventType[] = ['field-corrected', 'conflict-resolved', 'analyst-input', 'exception-reopened', 'parameter-changed', 'document-removed', 'snapshot-approved', 'snapshot-rejected', 'narrative-edited', 'field-not-disclosed', 'exposure-confirmed'];

function apply(s: CaseState, e: ReviewEvent): void {
  s.version = Math.max(s.version, e.version);
  const by = e.actor.name;
  const tid = e.target?.id ?? '';
  if (CHANGES.includes(e.type) && !(e.type === 'exception-reopened' && !e.payload?.fieldId)) {
    if (e.type === 'parameter-changed' || e.type === 'exposure-confirmed') s.changes.params = e.version;
    else if (e.type === 'document-removed' || e.type === 'snapshot-approved' || e.type === 'snapshot-rejected') s.changes.docs = e.version;
    else if (e.type === 'narrative-edited') s.changes.narrative[tid] = e.version;
    else s.changes.fields[e.type === 'exception-reopened' ? String(e.payload!.fieldId) : tid] = e.version;
    backToDraft(s, e);
  }
  if (e.type === 'second-readings-recorded') {
    // a second reading can confirm a value or make it a conflict: the values it reads have changed
    const read = ((e.payload?.readings as { fieldId?: unknown }[] | undefined) ?? []).map((r) => r?.fieldId).filter((x): x is string => typeof x === 'string');
    for (const fid of read) s.changes.fields[fid] = e.version;
    if (read.length) backToDraft(s, e);
  }
  switch (e.type) {
    case 'field-corrected':
      s.overrides[tid] = { eventId: e.id, kind: 'correction', value: (e.after ?? null) as FieldValue, unit: (e.payload?.unit as any) ?? 'TEXT', reason: e.reason ?? '', source: e.source ?? null, by, at: e.at, ...clauseRefOf(e) };
      break;
    case 'conflict-resolved':
      s.overrides[tid] = {
        eventId: e.id,
        kind: 'selection',
        value: (e.after ?? null) as FieldValue,
        unit: (e.payload?.unit as any) ?? 'TEXT',
        reason: e.reason ?? '',
        source: e.source ?? null,
        candidateId: (e.payload?.candidateId as string) ?? null,
        valueKey: (e.payload?.valueKey as string) ?? null,
        by,
        at: e.at,
      };
      break;
    case 'analyst-input': {
      const ov: Override = { eventId: e.id, kind: 'analyst-input', value: (e.after ?? null) as FieldValue, unit: (e.payload?.unit as any) ?? 'TEXT', reason: e.reason ?? '', source: e.source ?? null, by, at: e.at, ...clauseRefOf(e) };
      const ai = e.payload?.ai as { model?: string | null; task?: string; readingEventId?: string | null; batch?: string | null; value?: FieldValue; citation?: Citation | null } | undefined;
      // Only the acceptance of a reading recorded by "Fill gaps with AI", or of a second reading,
      // marks the value as an AI reading: it carries the value that was checked and its page. A
      // value found with the one-field search carries neither, and stays the person's own input.
      // So a marked value without a citation is always one the person changed before recording it.
      if (ai && (ai.task === 'fill-gaps' || ai.task === 'second-reading') && ai.value !== undefined && ai.value !== null && ai.citation) {
        ov.ai = { model: ai.model ?? null, readingEventId: ai.readingEventId ?? null, batch: ai.batch ?? null, ...(ai.task === 'second-reading' ? { task: ai.task } : {}) };
        // the page is cited only for the value that was checked against it: a value changed before it was recorded is the person's own
        if (ai.value === ov.value) ov.citation = ai.citation;
      }
      s.overrides[tid] = ov;
      break;
    }
    case 'ai-readings-recorded':
      for (const r of (e.payload?.readings as Omit<AiReading, 'eventId' | 'at'>[] | undefined) ?? []) {
        if (!r || typeof r.fieldId !== 'string') continue;
        const rd: AiReading = { ...r, eventId: e.id, at: e.at };
        const prev = s.aiReadings[r.fieldId];
        // a later answer that is not checked never replaces a checked reading, while the page it cites is still in the case
        const prevDoc = prev?.citation?.docId;
        if (prev?.outcome === 'checked' && rd.outcome !== 'checked' && !(prevDoc && (s.excludedDocIds.includes(prevDoc) || s.removedDocIds.includes(prevDoc)))) continue;
        // a checked reading of a value a reviewer turned down is kept with that decision, and never offered
        const down = rd.outcome === 'checked' ? (s.declinedReadings[r.fieldId] ?? []).find((d) => sameValue(d.reading.value, rd.value)) : undefined;
        if (down) {
          s.declinedReadings[r.fieldId].push({ ...down, reading: rd, acceptedBy: null, acceptedAt: null });
          if (prev && prev.outcome !== 'checked') delete s.aiReadings[r.fieldId];
          continue;
        }
        s.aiReadings[r.fieldId] = rd;
      }
      break;
    case 'second-readings-recorded':
      for (const r of (e.payload?.readings as Omit<SecondReading, 'eventId' | 'at'>[] | undefined) ?? []) {
        if (!r || typeof r.fieldId !== 'string') continue;
        // a reading of a value a reviewer turned down is kept in the event log only: it is never applied again
        if ((s.declinedSecondReadings[r.fieldId] ?? []).some((d) => d.reading.outcome === 'read' && r.outcome === 'read' && sameValue(d.reading.value, r.value))) continue;
        s.secondReadings[r.fieldId] = { ...r, eventId: e.id, at: e.at };
      }
      break;
    case 'snapshot-approved':
      s.approvals[tid] = { status: 'approved', by, at: e.at, note: e.reason };
      break;
    case 'snapshot-rejected':
      s.approvals[tid] = { status: 'rejected', by, at: e.at, note: e.reason };
      break;
    case 'document-removed':
      if (!s.excludedDocIds.includes(tid)) s.excludedDocIds.push(tid);
      break;
    case 'exception-accepted': {
      const nd = tid.startsWith('missing:') ? s.notDisclosed[tid.slice('missing:'.length)] : undefined;
      s.accepted[tid] = { by, role: e.actor.role, at: e.at, rationale: e.reason ?? '', eventId: e.id, ...(nd ? { record: nd.eventId } : {}) };
      break;
    }
    case 'field-not-disclosed':
      // recorded, or withdrawn, only with a reason (the screens ask for one; a replayed event must have it too)
      if ((e.reason ?? '').trim().length < 5) break;
      if (e.payload?.withdraw) delete s.notDisclosed[tid];
      else s.notDisclosed[tid] = { by, role: e.actor.role, at: e.at, reason: e.reason ?? '', pages: String(e.payload?.pages ?? ''), eventId: e.id };
      // a confirmation was of the record as it then stood: a new record, or none, is confirmed afresh.
      // A gap accepted as it was, with no record standing, stays accepted.
      if (s.accepted[`missing:${tid}`]?.record) delete s.accepted[`missing:${tid}`];
      break;
    case 'ai-reading-rejected': {
      // a checked reading still waiting for a person, turned down with a reason before anyone accepted
      // it (a value accepted from it is removed by reopening instead): kept, never offered again
      const rd = s.aiReadings[tid];
      if ((e.reason ?? '').trim().length < 5 || !rd || rd.outcome !== 'checked' || rd.eventId !== e.payload?.readingEventId) break;
      if (s.overrides[tid]?.ai?.readingEventId === rd.eventId) break;
      (s.declinedReadings[tid] ??= []).push({ reading: rd, acceptedBy: null, acceptedAt: null, by, at: e.at, reason: (e.reason ?? '').trim(), eventId: e.id });
      delete s.aiReadings[tid];
      break;
    }
    case 'exception-reopened': {
      delete s.accepted[tid];
      const fid = e.payload?.fieldId ? String(e.payload.fieldId) : null;
      if (fid) {
        // the reading the removed value came from is turned down with it: kept for the record, never
        // offered again. A value the person changed before recording it was the person's own, not the
        // reading's: the reading was not accepted, and is offered again
        const ov = s.overrides[fid];
        const rd = s.aiReadings[fid];
        const second = s.secondReadings[fid];
        if (ov?.ai?.task === 'second-reading' && second && second.eventId === ov.ai.readingEventId && sameValue(ov.value, second.value)) {
          (s.declinedSecondReadings[fid] ??= []).push({ reading: second, by, at: e.at, reason: e.reason ?? '', eventId: e.id });
          delete s.secondReadings[fid];
        } else if (ov?.ai?.readingEventId && ov.ai.task !== 'second-reading' && rd && rd.eventId === ov.ai.readingEventId && sameValue(ov.value, rd.value)) {
          (s.declinedReadings[fid] ??= []).push({ reading: rd, acceptedBy: ov.by, acceptedAt: ov.at, by, at: e.at, reason: e.reason ?? '', eventId: e.id });
          delete s.aiReadings[fid];
        }
        delete s.overrides[fid];
      }
      break;
    }
    case 'parameter-changed': {
      const after = (e.after ?? {}) as Record<string, unknown>;
      s.params = { ...s.params, ...(after as Partial<CaseParameters>) };
      break;
    }
    case 'section-approved':
      s.sections[tid] = { status: 'approved', by, at: e.at, note: e.reason, version: e.version };
      break;
    case 'section-returned':
      s.sections[tid] = { status: 'returned', by, at: e.at, note: e.reason, version: e.version };
      break;
    case 'narrative-edited':
      s.narrative[tid] = { text: String(e.after ?? ''), by, at: e.at, eventId: e.id, ai: (e.payload?.ai as { model?: string } | undefined)?.model ?? null };
      break;
    case 'comment-added':
      s.comments.push({ id: e.id, target: tid || null, text: e.reason ?? '', by, at: e.at });
      if (e.target?.kind === 'rule') s.ruleNotes[tid] = e.reason ?? '';
      break;
    case 'note-submitted':
      // a note goes for review only with the analyst's recommendation written and an amount proposed;
      // a submission without them stays in the trail and leaves the note as it was
      // (an amount of 0 is no amount, as for the policy checks)
      if (!s.narrative['recommendation'] || !(s.params.proposedAmountInr !== null && s.params.proposedAmountInr > 0)) break;
      s.note = { status: 'submitted', by, at: e.at, comment: e.reason, version: e.version };
      break;
    case 'note-approved':
      // only a note submitted for review is approved, and never by the person who submitted it
      if (s.note.status !== 'submitted' || s.note.by === by) break;
      s.note = { status: 'approved', by, at: e.at, comment: e.reason, version: e.version };
      break;
    case 'note-returned':
      s.note = { status: 'returned', by, at: e.at, comment: e.reason, version: e.version };
      break;
    case 'exposure-confirmed': {
      // the figures of the summary as on one date, confirmed current on a later one, with a reason;
      // a record without its dates or reason changes nothing, and `withdraw` takes the record back
      if (e.payload?.withdraw) {
        s.exposureConfirmation = null;
        break;
      }
      const asOf = e.payload?.asOf;
      const currentOn = e.payload?.currentOn;
      const iso = (x: unknown): x is string => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x);
      if (!iso(asOf) || !iso(currentOn) || currentOn < asOf || (e.reason ?? '').trim().length < 5) break;
      s.exposureConfirmation = { asOf, currentOn, by, at: e.at, reason: (e.reason ?? '').trim(), eventId: e.id };
      break;
    }
    default:
      break;
  }
}

/** The clause and page of the policy a person gave with a threshold they entered or corrected. */
function clauseRefOf(e: ReviewEvent): { clauseRef?: Override['clauseRef'] } {
  const c = e.payload?.clauseRef as { clause?: unknown; page?: unknown; docId?: unknown; wording?: unknown } | undefined;
  if (!c || typeof c.clause !== 'string' || !c.clause.trim() || c.clause.length > 40) return {};
  const page = typeof c.page === 'number' && Number.isInteger(c.page) && c.page > 0 ? c.page : null;
  const wording = c.wording === 'less than' || c.wording === 'not above' ? c.wording : null;
  return { clauseRef: { clause: c.clause.trim(), page, docId: typeof c.docId === 'string' ? c.docId : null, ...(wording ? { wording } : {}) } };
}

/** An approved note no longer stands once its content changes. */
function backToDraft(s: CaseState, e: ReviewEvent): void {
  if (s.note.status === 'approved' && e.actor.role !== 'system')
    s.note = { status: 'draft', by: e.actor.name, at: e.at, comment: `Changed after approval (${e.type.replace(/-/g, ' ')} by ${e.actor.name} at version ${e.version}); the note must be submitted and approved again`, version: e.version };
}

let counter = 0;
export function newEventId(): string {
  counter = (counter + 1) % 1e6;
  return `ev-${Date.now().toString(36)}-${counter.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Events that record something about the case without changing it: they keep the case version.
 * The readings of the language model are among them: a reading is a suggestion, and no value of
 * the case changes until a person accepts it (an analyst input, which does move the version).
 */
const KEEPS_VERSION: ReviewEventType[] = ['outputs-generated', 'export', 'ai-readings-recorded'];

export function makeEvent(
  events: ReviewEvent[],
  type: ReviewEventType,
  actor: User | { id: string; name: string; role: 'system' },
  fields: Partial<Omit<ReviewEvent, 'id' | 'seq' | 'type' | 'actor' | 'version'>> = {},
): ReviewEvent {
  const seq = events.length ? Math.max(...events.map((e) => e.seq)) + 1 : 1;
  // recording an export changes nothing in the case, so files generated together share a version
  const step = KEEPS_VERSION.includes(type) ? 0 : 1;
  const version = events.length ? Math.max(...events.map((e) => e.version)) + step : 1;
  return { id: newEventId(), seq, type, at: fields.at ?? new Date().toISOString(), actor: { id: actor.id, name: actor.name, role: actor.role }, version, ...fields };
}

/**
 * Maker-checker: the person whose value is in use (they corrected, selected, confirmed or entered
 * it) cannot approve a section that uses it. Once someone else sets the value again, or the change
 * is reopened, the value is no longer theirs.
 */
export function makerCheckerConflict(events: ReviewEvent[], approverId: string, fieldIds: string[]): string[] {
  const author = new Map<string, string | null>();
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    if (['field-corrected', 'conflict-resolved', 'analyst-input'].includes(e.type) && e.target) author.set(e.target.id, e.actor.id);
    else if (e.type === 'exception-reopened' && e.payload?.fieldId) author.set(String(e.payload.fieldId), null);
  }
  return [...new Set(fieldIds.filter((id) => author.get(id) === approverId))];
}

// Event-sourced review workflow. The case state (overrides, approvals, accepted exceptions,
// section sign-off, narrative edits, parameters) is never edited in place: every action is an
// append-only event, and the state is rebuilt by replaying events. Sources are immutable and
// identified by checksum, so regenerating outputs never overwrites a source.

import type { CaseParameters, FieldValue, Override, ReviewEvent, ReviewEventType, Role, User } from '../types';

export const DEMO_USERS: User[] = [
  { id: 'u-priya', name: 'Priya Sharma', role: 'analyst' },
  { id: 'u-rahul', name: 'Rahul Verma', role: 'reviewer' },
  { id: 'u-anita', name: 'Anita Rao', role: 'approver' },
  { id: 'u-audit', name: 'Internal Audit', role: 'auditor' },
  { id: 'u-view', name: 'Business viewer', role: 'viewer' },
];

/** What each role may do. Viewers and auditors are read-only. */
export const PERMISSIONS: Record<Role, ReviewEventType[]> = {
  analyst: ['document-ingested', 'document-removed', 'pipeline-run', 'field-corrected', 'conflict-resolved', 'analyst-input', 'parameter-changed', 'comment-added', 'exception-accepted', 'outputs-generated', 'export', 'narrative-edited', 'note-submitted'],
  reviewer: ['snapshot-approved', 'snapshot-rejected', 'field-corrected', 'conflict-resolved', 'exception-accepted', 'exception-reopened', 'comment-added', 'section-approved', 'section-returned', 'note-returned', 'outputs-generated', 'export', 'document-removed', 'pipeline-run'],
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

export interface CaseState {
  params: CaseParameters;
  overrides: Record<string, Override>;
  approvals: Record<string, { status: 'approved' | 'rejected'; by: string; at: string; note?: string | null }>;
  excludedDocIds: string[];
  removedDocIds: string[];
  accepted: Record<string, { by: string; role: Role | 'system'; at: string; rationale: string; eventId: string }>;
  sections: Record<string, { status: 'approved' | 'returned'; by: string; at: string; note?: string | null; version: number }>;
  /** saved narrative per section; `ai` names the model when the text started as an AI draft */
  narrative: Record<string, { text: string; by: string; at: string; eventId: string; ai?: string | null }>;
  comments: { id: string; target: string | null; text: string; by: string; at: string }[];
  ruleNotes: Record<string, string>;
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

const CHANGES: ReviewEventType[] = ['field-corrected', 'conflict-resolved', 'analyst-input', 'exception-reopened', 'parameter-changed', 'document-removed', 'snapshot-approved', 'snapshot-rejected', 'narrative-edited'];

function apply(s: CaseState, e: ReviewEvent): void {
  s.version = Math.max(s.version, e.version);
  const by = e.actor.name;
  const tid = e.target?.id ?? '';
  if (CHANGES.includes(e.type) && !(e.type === 'exception-reopened' && !e.payload?.fieldId)) {
    if (e.type === 'parameter-changed') s.changes.params = e.version;
    else if (e.type === 'document-removed' || e.type === 'snapshot-approved' || e.type === 'snapshot-rejected') s.changes.docs = e.version;
    else if (e.type === 'narrative-edited') s.changes.narrative[tid] = e.version;
    else s.changes.fields[e.type === 'exception-reopened' ? String(e.payload!.fieldId) : tid] = e.version;
    // an approved note no longer stands once its content changes
    if (s.note.status === 'approved' && e.actor.role !== 'system')
      s.note = { status: 'draft', by, at: e.at, comment: `Changed after approval (${e.type.replace(/-/g, ' ')} by ${by} at version ${e.version}); the note must be submitted and approved again`, version: e.version };
  }
  switch (e.type) {
    case 'field-corrected':
      s.overrides[tid] = { eventId: e.id, kind: 'correction', value: (e.after ?? null) as FieldValue, unit: (e.payload?.unit as any) ?? 'TEXT', reason: e.reason ?? '', source: e.source ?? null, by, at: e.at };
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
        by,
        at: e.at,
      };
      break;
    case 'analyst-input':
      s.overrides[tid] = { eventId: e.id, kind: 'analyst-input', value: (e.after ?? null) as FieldValue, unit: (e.payload?.unit as any) ?? 'TEXT', reason: e.reason ?? '', source: e.source ?? null, by, at: e.at };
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
    case 'exception-accepted':
      s.accepted[tid] = { by, role: e.actor.role, at: e.at, rationale: e.reason ?? '', eventId: e.id };
      break;
    case 'exception-reopened':
      delete s.accepted[tid];
      if (e.payload?.fieldId) delete s.overrides[e.payload.fieldId as string];
      break;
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
      s.note = { status: 'submitted', by, at: e.at, comment: e.reason, version: e.version };
      break;
    case 'note-approved':
      s.note = { status: 'approved', by, at: e.at, comment: e.reason, version: e.version };
      break;
    case 'note-returned':
      s.note = { status: 'returned', by, at: e.at, comment: e.reason, version: e.version };
      break;
    default:
      break;
  }
}

let counter = 0;
export function newEventId(): string {
  counter = (counter + 1) % 1e6;
  return `ev-${Date.now().toString(36)}-${counter.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/** Events that record something about the case without changing it: they keep the case version. */
const KEEPS_VERSION: ReviewEventType[] = ['outputs-generated', 'export'];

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

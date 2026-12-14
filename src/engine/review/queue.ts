// The review queue: everything a person must decide on a case, in one list, and the events each
// decision records. The screen (src/app/views/Queue.tsx) and the scripted test of the queue use the
// same functions, so what the test runs through is what a person runs through.
//
// A row is one field and one kind of decision:
// - a checked AI suggestion for a missing value (accept, reject, or edit and record it);
// - a conflict between readings (use the proposed value, use another, or enter one with a reason),
//   including a blind second reading that disagrees with the value in use when no check could settle
//   which is right;
// - a low-confidence value (confirm it against the page, or correct it);
// - a missing critical value (enter it by hand with its page, search again, or record it as not
//   disclosed);
// - a "not disclosed" candidate: a value the note needs that the AI search did not find, or whose
//   AI reading a person turned down;
// - an analyst's record that a critical value is not disclosed, which a reviewer confirms.
//
// Nothing is decided here: every row waits for a person, every decision is an event with the
// person's reason, and a conflict is never decided in bulk (only checked AI suggestions are). A row
// settled on another screen (its exception accepted there) leaves the queue, and a decision is
// refused when the value changed after the row was shown.

import type { CaseResult } from '../pipeline';
import type { Citation, FieldRecord, FieldValue, ReviewEvent, ReviewEventType, Role, Unit } from '../types';
import { acceptanceEvents, hasCheckedReading, noteUses } from '../ai/fill';
import { secondConflict, secondUnconfirmed, useSecondReadingEvent } from '../ai/second';
import { findable } from '../ai/tasks';
import { AccessIndex } from '../security/access';
import { periodLabel } from '../catalog/periods';
import { RULES } from '../policy/engine';
import { valueKey } from '../util/hash';
import { can, canAccept } from './events';

type EventFields = Partial<Omit<ReviewEvent, 'id' | 'seq' | 'type' | 'actor' | 'version'>>;
/** One event a decision records, in the order given. */
export interface QueueEvent {
  type: ReviewEventType;
  fields: EventFields;
}

export type QueueKind = 'ai-suggestion' | 'conflict' | 'low-confidence' | 'missing' | 'not-disclosed' | 'confirm-not-disclosed';

export const KIND_ORDER: QueueKind[] = ['ai-suggestion', 'conflict', 'low-confidence', 'missing', 'not-disclosed', 'confirm-not-disclosed'];

export const KIND_LABELS: Record<QueueKind, string> = {
  'ai-suggestion': 'AI suggestion',
  conflict: 'Conflict',
  'low-confidence': 'Low confidence',
  missing: 'Missing',
  'not-disclosed': 'Not disclosed?',
  'confirm-not-disclosed': 'Not disclosed: confirm',
};

/** One value a row offers, with where it was read. */
export interface QueueReading {
  origin: 'source' | 'ai' | 'second-reading';
  value: FieldValue;
  citation: Citation | null;
  /** the candidate a selection records */
  candidateId: string | null;
  /** the value the engine proposes for this row: A uses it */
  proposed: boolean;
  confidence: number | null;
  /** a reading of a page image: the words the model saw printed next to the figure */
  quote?: string | null;
  /** the person signed in can use this reading here (a second reading without a quote to cite cannot be) */
  usable: boolean;
}

export interface PageRef {
  docId: string;
  /** null for a source without pages, such as a spreadsheet: the locator says where in it */
  page: number | null;
  bbox?: [number, number, number, number] | null;
  excerpt?: string | null;
  locator?: string;
  /** a page where related values were read: nothing of this value was read there */
  near?: boolean;
  /** the first page an AI search read without finding the value: nothing of it was read there */
  searched?: boolean;
}

/** What each key does on a row for the person signed in; null when it cannot be done here. */
export interface QueueKeys {
  /** A */
  accept: string | null;
  /** R */
  reject: string | null;
  /** E: a value entered or corrected with its source and a reason */
  edit: string | null;
  /** D: recorded as not disclosed, with the pages checked and a reason */
  notDisclosed: string | null;
  /** 1 to 9: use that reading (a conflict) */
  pick: boolean;
  /** T: search the public pages again with more pages */
  retry: boolean;
  /** a policy threshold: decided on the Policy screen, with the clause and page of the Investment Policy */
  policy: string | null;
}

export interface QueueItem {
  id: string;
  kind: QueueKind;
  fieldId: string;
  label: string;
  unit: Unit;
  critical: boolean;
  /** a policy threshold: settled on the Policy screen with its clause and page, not here */
  policy: boolean;
  readings: QueueReading[];
  /** where to look first: the page of the proposed reading, or a page likely to hold a missing value */
  page: PageRef | null;
  /** the public pages the AI search read for a missing value */
  searched: { docId: string; page: number }[];
  keys: QueueKeys;
  /** the row is decided by another role (maker-checker), not by the person signed in */
  waitingFor: 'analyst' | 'reviewer' | null;
  /** why the row is in the queue, in one sentence */
  why: string;
  /** a "not disclosed" record by the person signed in still needs a reviewer's confirmation */
  checker: boolean;
  /** what the row was shown on (see stampOf): a decision on an older stamp is refused */
  stamp: string;
}

export interface Queue {
  /** the rows, in the order they are worked through */
  items: QueueItem[];
  /** the rows the person signed in can decide */
  open: QueueItem[];
  /** missing values the note uses that no AI search has looked for yet (not rows: run "Fill gaps with AI" first) */
  unsearched: number;
}

export type QueueCase = Pick<CaseResult, 'fields' | 'exceptions' | 'note' | 'params' | 'state' | 'metrics' | 'policy' | 'docs'>;

const POLICY_THRESHOLDS = new Set(RULES.flatMap((r) => r.params));
const nameOf = (f: FieldRecord) => `${f.label}${f.period ? ` (${periodLabel(f.period)})` : ''}`;
const isTable = (v: FieldValue) => typeof v === 'object' && v !== null && !Array.isArray(v);
const pageOf = (c: Citation | null | undefined): PageRef | null => (c && c.docId !== 'review' ? { docId: c.docId, page: c.page ?? null, bbox: c.bbox ?? null, excerpt: c.excerpt, ...(c.locator ? { locator: c.locator } : {}) } : null);
type Reading = Omit<QueueReading, 'usable'>;

/**
 * What a decision on a field rests on: its status and value, the readings offered, the records and
 * exceptions on it. A decision made on a row shown before any of these changed is refused.
 */
export function stampOf(r: QueueCase, f: FieldRecord, exceptions: QueueCase['exceptions'] = r.exceptions.filter((e) => e.fieldId === f.id)): string {
  return valueKey([
    f.status,
    valueKey(f.value),
    f.aiReading?.eventId ?? null,
    f.aiReading?.outcome ?? null,
    f.secondReading?.reading?.eventId ?? null,
    f.secondReading?.effect ?? null,
    f.notDisclosed?.eventId ?? null,
    f.override?.eventId ?? null,
    f.conflict?.proposedCandidateId ?? null,
    f.candidates.map((c) => c.id),
    r.state.declinedReadings[f.id]?.length ?? 0,
    exceptions.map((e) => `${e.id}:${e.status}`),
  ]);
}

/**
 * The readings of a field in conflict, the proposed one first. A blind second reading that no check
 * could settle is shown beside them, so the person sees every value read.
 */
function conflictReadings(f: FieldRecord): Reading[] {
  const byId = new Map(f.candidates.map((c) => [c.id, c]));
  const aside = new Set((f.setAside ?? []).map((s) => s.candidateId));
  const proposedId = f.conflict?.proposedCandidateId ?? null;
  const out: Reading[] = [];
  const rd = f.secondReading?.reading;
  const second: Reading | null = rd && rd.value !== null ? { origin: 'second-reading', value: rd.value, citation: rd.citation, candidateId: null, proposed: false, confidence: null, quote: rd.quote ?? null } : null;
  if (secondConflict(f) || (f.status !== 'conflict' && secondUnconfirmed(f))) {
    // the engine's value against a blind second reading of the same page
    const engine = (proposedId && byId.get(proposedId)) || f.primary;
    if (engine) out.push({ origin: 'source', value: engine.value, citation: engine.citation, candidateId: engine.id, proposed: true, confidence: engine.confidence });
    if (second) out.push(second);
    return out;
  }
  for (const v of f.conflict?.values ?? []) {
    const ids = v.candidateIds.filter((id) => byId.has(id) && !aside.has(id));
    const c = byId.get(ids.includes(proposedId ?? '') ? proposedId! : ids[0] ?? v.candidateIds[0]);
    if (!c) continue;
    out.push({ origin: 'source', value: c.value, citation: c.citation, candidateId: c.id, proposed: !!proposedId && v.candidateIds.includes(proposedId), confidence: c.confidence });
  }
  out.sort((a, b) => Number(b.proposed) - Number(a.proposed));
  if (second && secondUnconfirmed(f)) out.push(second);
  return out;
}

/**
 * Where a missing value is most likely printed: a reading seen and not used, the first page the AI
 * search read, or else a page where related values were read (the same value for another period,
 * then the values of its group), marked as such.
 */
function missingPage(r: QueueCase, f: FieldRecord, declined: QueueCase['state']['declinedReadings'][string] | undefined): PageRef | null {
  // a page to read and enter the value from: a source without pages (a web page, a sheet) is not one
  const paged = (c: Citation | null | undefined) => (c?.page ? pageOf(c) : null);
  const own = paged(f.aiReading?.citation) ?? paged(declined?.[declined.length - 1]?.reading.citation) ?? paged(f.setAside?.map((s) => f.candidates.find((c) => c.id === s.candidateId)?.citation).find((c) => c?.page)) ?? (f.aiReading?.pages[0] ? { docId: f.aiReading.pages[0].docId, page: f.aiReading.pages[0].page, searched: true } : null);
  if (own) return own;
  const cited = (list: FieldRecord[]) => list.map((x) => x.primary?.citation).find((c): c is Citation => !!c && !!c.page && c.docType !== 'INVESTMENT_POLICY' && c.docType !== 'EXPOSURE_SUMMARY');
  const all = Object.values(r.fields).filter((x) => x.id !== f.id);
  const near = cited(all.filter((x) => x.fieldKey === f.fieldKey)) ?? cited(all.filter((x) => x.group === f.group));
  return near ? { docId: near.docId, page: near.page!, near: true } : null;
}

/**
 * The queue of a case for a person in the given role. Every row is listed; `open` holds the rows the
 * role can decide (a viewer, auditor or approver decides none of them).
 */
export function reviewQueue(r: QueueCase, role: Role): Queue {
  const used = noteUses(r);
  const idx = new AccessIndex(r);
  const may = (t: ReviewEventType) => can(role, t);
  const maker = role === 'analyst' || role === 'reviewer';
  const exceptionsOf = new Map<string, QueueCase['exceptions']>();
  for (const e of r.exceptions) if (e.fieldId) (exceptionsOf.get(e.fieldId) ?? exceptionsOf.set(e.fieldId, []).get(e.fieldId)!).push(e);
  const items: QueueItem[] = [];
  let unsearched = 0;
  for (const f of Object.values(r.fields)) {
    const declined = r.state.declinedReadings[f.id];
    const critical = f.mandatory === 'critical';
    const policy = POLICY_THRESHOLDS.has(f.fieldKey);
    const table = f.unit === 'TABLE';
    const unconfirmed = secondUnconfirmed(f);
    let kind: QueueKind | null = null;
    let why = '';
    if (f.status === 'conflict') {
      kind = 'conflict';
      why = secondConflict(f) ? 'A blind second reading of the same page disagrees with the value the engine read.' : 'The sources state different values. None is used until a person picks one.';
      if (unconfirmed) why = `${why} A blind second reading of the page reads another value again, and no check could settle it.`;
    } else if (unconfirmed) {
      kind = 'conflict';
      why = 'A blind second reading of the same page reads a different value, and no check could settle which is right. The value in use stays until a person decides.';
    } else if (f.status === 'low-confidence') {
      kind = 'low-confidence';
      why = 'The value rests on a reading the engine is not sure of. Check it against the page.';
    } else if (f.status === 'missing') {
      const nd = f.notDisclosed;
      const ex = r.exceptions.find((e) => e.id === `missing:${f.id}`);
      if (nd) {
        if (ex?.status === 'open') {
          kind = 'confirm-not-disclosed';
          why = `${nd.by} recorded that the documents do not disclose this value (pages checked: ${nd.pages}). A reviewer confirms the record.`;
        }
      } else if (hasCheckedReading(f)) {
        kind = 'ai-suggestion';
        why = 'The AI search read this value and it passed every check. It is not used until a person accepts it.';
      } else if (f.mandatory !== 'optional' && (critical || used.has(f.id))) {
        const searched = f.aiReading?.outcome === 'not-found' || !!declined?.length;
        if (searched) {
          kind = 'not-disclosed';
          why = f.aiReading?.outcome === 'not-found' && !declined?.length ? `Neither the readers nor the AI search (${f.aiReading.pages.length} public page${f.aiReading.pages.length === 1 ? '' : 's'}) found it. If the documents do not state it, record it as not disclosed.` : 'A person turned down the AI reading of this value. Enter the right value, or record that the documents do not disclose it.';
        } else if (critical) {
          kind = 'missing';
          why = f.aiReading?.outcome === 'failed-check' ? 'The AI search read a value that failed a check. Read the page, and enter the value by hand if it is there.' : 'No source states this critical value.';
        } else unsearched++;
      }
    }
    if (!kind) continue;

    // a row a person settled on another screen, by accepting its exception there with a reason
    const own = exceptionsOf.get(f.id) ?? [];
    // (an unconfirmed second reading of a value the engine is not sure of settles both questions)
    const unsure = [`low-confidence:${f.id}`, `validation:${f.id}`, `implausible:${f.id}`];
    const settledBy =
      kind === 'conflict'
        ? [f.status === 'conflict' ? `conflict:${f.id}` : '', unconfirmed ? `second-reading:${f.id}` : '', ...(f.status === 'low-confidence' ? unsure : [])]
        : kind === 'low-confidence'
          ? unsure
          : kind === 'missing' || kind === 'not-disclosed'
            ? [`missing:${f.id}`]
            : [];
    const raised = own.filter((e) => settledBy.includes(e.id));
    if (raised.length && raised.every((e) => e.status !== 'open')) continue;

    const read: Reading[] =
      kind === 'conflict'
        ? conflictReadings(f)
        : kind === 'low-confidence' && f.primary
          ? [{ origin: 'source', value: f.primary.value, citation: f.primary.citation, candidateId: f.primary.id, proposed: true, confidence: f.primary.confidence }]
          : kind === 'ai-suggestion'
            ? [{ origin: 'ai', value: f.aiReading!.value, citation: f.aiReading!.citation, candidateId: null, proposed: true, confidence: null }]
            : [];
    // what this person can use: a second reading is recorded by an analyst, with its quote as the source
    const readings: QueueReading[] = read.map((x) => ({
      ...x,
      usable: !policy && (x.origin === 'source' ? x.candidateId !== null && may('conflict-resolved') : may('analyst-input') && (x.origin === 'ai' || useSecondReadingEvent(f, 'check', () => '') !== null)),
    }));
    const proposed = readings.find((x) => x.proposed) ?? null;
    const others = readings.filter((x) => !x.proposed);
    const page = proposed ? pageOf(proposed.citation) : readings.length ? pageOf(readings[0].citation) : missingPage(r, f, declined);

    // what this person may do here
    const keys: QueueKeys = { accept: null, reject: null, edit: null, notDisclosed: null, pick: false, retry: false, policy: null };
    if (policy) {
      // a threshold of the Investment Policy is settled on the Policy screen, with its clause and page
      if (f.status === 'missing' ? may('analyst-input') : may('conflict-resolved') || may('field-corrected')) keys.policy = 'Open the Policy screen';
    } else {
      const enter = f.status === 'missing' || (f.status === 'conflict' && role === 'analyst') ? may('analyst-input') : may('field-corrected');
      if (!table && enter) keys.edit = f.status === 'missing' ? 'Enter by hand' : f.status === 'conflict' ? 'Enter another value' : 'Correct the value';
      if (kind === 'ai-suggestion') {
        if (proposed?.usable) keys.accept = 'Accept the AI reading';
        if (may('ai-reading-rejected')) keys.reject = 'Reject the AI reading';
      } else if (kind === 'conflict') {
        if (proposed?.usable) keys.accept = f.status === 'conflict' ? 'Use the proposed value' : 'Keep the value in use';
        if (others.length === 1 && others[0].usable) keys.reject = others[0].origin === 'second-reading' ? 'Use the second reading instead' : 'Use the other value instead';
        keys.pick = readings.some((x) => x.usable);
      } else if (kind === 'low-confidence') {
        if (proposed?.usable) keys.accept = 'Confirm the value';
        if (!table && may('field-corrected')) keys.reject = 'Wrong: enter the right value';
      } else if (kind === 'missing' || kind === 'not-disclosed') {
        if (may('field-not-disclosed')) keys.notDisclosed = 'Record as not disclosed';
        if (kind === 'not-disclosed' && may('field-not-disclosed')) keys.accept = 'Record as not disclosed';
        // only a public value is ever looked for by a model
        keys.retry = may('analyst-input') && findable(f) && idx.field(f.id) === 'PUBLIC';
      } else if (kind === 'confirm-not-disclosed') {
        keys.edit = null;
        // the checker's decision: the analyst who recorded it waits (and may still withdraw it on the Extracted fields screen)
        if (may('exception-accepted') && canAccept(role, 'critical')) {
          keys.accept = 'Confirm the record';
          if (may('field-not-disclosed')) keys.reject = 'Withdraw the record';
        }
      }
    }
    const waitingFor = !maker || acts(keys) ? null : kind === 'confirm-not-disclosed' ? 'reviewer' : 'analyst';
    if (policy) why = `${why} A policy threshold is settled on the Policy screen, with its clause and page.`;
    // a "not disclosed" record closes the gap only when its maker may accept an exception of its severity
    const gap = own.find((e) => e.id === `missing:${f.id}`);
    const checker = (kind === 'missing' || kind === 'not-disclosed') && !!gap && !canAccept(role, gap.severity);
    items.push({ id: `${kind}:${f.id}`, kind, fieldId: f.id, label: nameOf(f), unit: f.unit, critical, policy, readings, page, searched: f.aiReading?.pages ?? [], keys, waitingFor, why, checker, stamp: stampOf(r, f, own) });
  }
  const order = (k: QueueKind) => KIND_ORDER.indexOf(k);
  items.sort((a, b) => order(a.kind) - order(b.kind) || Number(b.critical) - Number(a.critical));
  const open = items.filter((i) => acts(i.keys));
  return { items, open, unsearched };
}

/** Whether a row offers the person anything to do. */
const acts = (k: QueueKeys) => !!(k.accept || k.reject || k.edit || k.notDisclosed || k.pick || k.policy);

/** The key that tells two showings of a row apart: the same row on a changed value is a new one. */
export const rowKey = (item: Pick<QueueItem, 'id' | 'stamp'>) => `${item.id}|${item.stamp}`;

export type Decision =
  /** A: the row's proposal (accept the AI reading, use the proposed value, confirm, record as not disclosed, confirm the record) */
  | { action: 'accept'; reason: string; pages?: string }
  /** 1 to 9: use reading n of a conflict (0-based) */
  | { action: 'pick'; reading: number; reason: string }
  /** R: reject the AI reading, use the other reading of a two-way conflict, or withdraw a not-disclosed record */
  | { action: 'reject'; reason: string }
  /** D */
  | { action: 'not-disclosed'; reason: string; pages: string }
  /** E: a value entered or corrected, with its source and a reason */
  | { action: 'enter'; value: FieldValue; source: string; reason: string; payload?: Record<string, unknown> };

/** A decision the queue cannot record, with the reason in plain words. */
export class QueueError extends Error {}

/** A decision on a row whose value changed after it was shown: the row is looked at again. */
export class StaleRowError extends QueueError {}

const REASON = 5;

/** The events a decision on a row records. Throws a QueueError when it cannot be recorded. */
export function decide(r: QueueCase, item: QueueItem, d: Decision, role: Role, sourceLabel: (c: Citation) => string): QueueEvent[] {
  const f = r.fields[item.fieldId];
  if (!f) throw new QueueError('This value is no longer in the case.');
  // the person decided on what the row showed: a value, reading or record that changed since is looked at again
  if (item.stamp !== stampOf(r, f)) throw new StaleRowError('This value changed while the row was open. Look at it again before you decide.');
  const reason = d.reason.trim();
  if (reason.length < REASON) throw new QueueError('Give a reason: it is recorded with your name.');
  const need = (label: string | null, what: string) => {
    if (!label) throw new QueueError(`${what} is not possible on this row for your role.`);
  };
  const target = { kind: 'field' as const, id: f.id };
  const select = (x: QueueReading): QueueEvent => {
    const c = f.candidates.find((k) => k.id === x.candidateId);
    if (!c) throw new QueueError('That reading is no longer in the case.');
    return {
      type: 'conflict-resolved',
      fields: {
        target,
        before: (f.status === 'conflict' || isTable(f.value) ? null : f.value) as FieldValue,
        after: (isTable(c.value) ? null : c.value) as FieldValue,
        reason,
        source: sourceLabel(c.citation),
        payload: { candidateId: c.id, unit: f.unit, confirm: f.status !== 'conflict', ...(isTable(c.value) ? { valueKey: valueKey(c.value) } : {}) },
      },
    };
  };
  const useReading = (x: QueueReading): QueueEvent[] => {
    if (x.origin === 'second-reading') {
      if (!can(role, 'analyst-input')) throw new QueueError('Only an analyst records the value of a second reading.');
      const ev = useSecondReadingEvent(f, reason, sourceLabel);
      if (!ev) throw new QueueError('This second reading has no quote or page to cite. To use its value, enter it with E and its source.');
      return [ev];
    }
    if (!can(role, 'conflict-resolved')) throw new QueueError('Your role does not pick between readings.');
    return [select(x)];
  };
  const notDisclosed = (pages: string | undefined): QueueEvent[] => {
    if (!pages || pages.trim().length < 3) throw new QueueError('Say which pages you checked.');
    return [{ type: 'field-not-disclosed', fields: { target, reason, payload: { pages: pages.trim() } } }];
  };

  switch (d.action) {
    case 'accept': {
      need(item.keys.accept, 'Accepting');
      if (item.kind === 'ai-suggestion') return acceptanceEvents([f], reason, sourceLabel);
      if (item.kind === 'conflict' || item.kind === 'low-confidence') {
        const p = item.readings.find((x) => x.proposed);
        if (!p) throw new QueueError('No value is proposed here: pick one of the readings.');
        return useReading(p);
      }
      if (item.kind === 'not-disclosed') return notDisclosed(d.pages);
      if (item.kind === 'confirm-not-disclosed') {
        if (reason.length < 10) throw new QueueError('Give a reason of at least ten characters: it is recorded with your name.');
        return [{ type: 'exception-accepted', fields: { target: { kind: 'exception', id: `missing:${f.id}` }, reason, payload: { type: 'missing-field', severity: 'critical' } } }];
      }
      throw new QueueError('Nothing is proposed on this row.');
    }
    case 'pick': {
      if (!item.keys.pick) throw new QueueError('Picking a reading is not possible on this row for your role.');
      const x = item.readings[d.reading];
      if (!x) throw new QueueError('There is no such reading.');
      if (!x.usable)
        throw new QueueError(
          x.origin !== 'second-reading' ? 'Your role does not pick between readings.' : can(role, 'analyst-input') ? 'This second reading has no quote or page to cite. To use its value, enter it with E and its source.' : 'Only an analyst records the value of a second reading.',
        );
      return useReading(x);
    }
    case 'reject': {
      need(item.keys.reject, 'Rejecting');
      if (item.kind === 'ai-suggestion') {
        const rd = f.aiReading!;
        return [{ type: 'ai-reading-rejected', fields: { target, before: null, after: null, reason, payload: { readingEventId: rd.eventId, value: rd.value, unit: f.unit, citation: rd.citation } } }];
      }
      if (item.kind === 'conflict') {
        const others = item.readings.filter((x) => !x.proposed);
        if (others.length !== 1) throw new QueueError('Pick one of the readings.');
        return useReading(others[0]);
      }
      if (item.kind === 'confirm-not-disclosed') return [{ type: 'field-not-disclosed', fields: { target, reason, payload: { withdraw: true } } }];
      throw new QueueError('On this row, R opens the form to enter the right value.');
    }
    case 'not-disclosed':
      need(item.keys.notDisclosed ?? (item.kind === 'not-disclosed' ? item.keys.accept : null), 'Recording as not disclosed');
      return notDisclosed(d.pages);
    case 'enter': {
      need(item.keys.edit ?? (item.kind === 'low-confidence' ? item.keys.reject : null), 'Entering a value');
      if (d.value === null || d.value === undefined || (typeof d.value === 'string' && !d.value.trim())) throw new QueueError('Enter the value.');
      if (d.source.trim().length < 3) throw new QueueError('Give the source of the value: the document and page.');
      const type: ReviewEventType = f.status === 'missing' || (f.status === 'conflict' && can(role, 'analyst-input')) ? 'analyst-input' : 'field-corrected';
      if (!can(role, type)) throw new QueueError('Your role does not enter values here.');
      return [{ type, fields: { target, before: (isTable(f.value) ? null : f.value) as FieldValue, after: d.value, reason, source: d.source.trim(), payload: { unit: f.unit, ...(d.payload ?? {}) } } }];
    }
  }
}

/**
 * "Accept all checked AI suggestions", with one reason: the events that accept every checked AI
 * suggestion among the rows, and nothing else. A conflict, a low-confidence value or a missing value
 * is never decided in bulk.
 */
export function acceptAllEvents(r: QueueCase, items: QueueItem[], reason: string, sourceLabel: (c: Citation) => string, batch: string): QueueEvent[] {
  if (reason.trim().length < REASON) throw new QueueError('Give a reason: it is recorded with your name on every value you accept.');
  // only rows still showing what they showed: a reading recorded since is looked at before it is accepted
  const fields = items
    .filter((i) => i.kind === 'ai-suggestion' && i.keys.accept)
    .map((i) => ({ i, f: r.fields[i.fieldId] }))
    .filter((x): x is { i: QueueItem; f: FieldRecord } => !!x.f && hasCheckedReading(x.f) && x.i.stamp === stampOf(r, x.f))
    .map((x) => x.f);
  return acceptanceEvents(fields, reason.trim(), sourceLabel, fields.length > 1 ? batch : null);
}

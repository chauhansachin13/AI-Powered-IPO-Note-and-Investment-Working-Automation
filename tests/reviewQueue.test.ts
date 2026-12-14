/**
 * The review queue (WP7): one list of everything a person must decide, and a scripted run through
 * it on the reference case, recorded the way the screen records it (through the browser's event
 * recorder, with its hash chain). The AI readings are made up; nothing is sent to a model.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { terminateOcr, useNodePlatform } from '../src/cli/nodePlatform';
import { buildCaseData } from '../src/cli/buildCase';
import { runCase, type CaseData, type CaseResult } from '../src/engine/pipeline';
import { DEMO_USERS, can, makeEvent } from '../src/engine/review/events';
import { QueueError, StaleRowError, acceptAllEvents, decide, reviewQueue, rowKey, type QueueItem } from '../src/engine/review/queue';
import { EventRecorder, type EventItem } from '../src/app/recorder';
import { sourcePrefill } from '../src/app/queueControls';
import { verifyStoredChain } from '../src/engine/output/audit';
import type { AiReading, Citation, ReviewEvent, Role, SecondReading, User } from '../src/engine/types';

const person = (role: Role): User => DEMO_USERS.find((u) => u.role === role)!;
const analyst = person('analyst');
const reviewer = person('reviewer');
const label = (c: Citation) => `${c.fileName} p.${c.page}`;

let data: CaseData;
/** the reference case with the outlook of its rating left unread: a missing critical value with no calculation to fall back on */
let noOutlook: CaseData;
let base: CaseResult;
let rhp: { docId: string; fileName: string };

beforeAll(async () => {
  useNodePlatform();
  data = (await buildCaseData('data/cases/tonbo.case.json', () => {})).data;
  base = runCase(data);
  noOutlook = { ...data, candidates: data.candidates.filter((c) => c.fieldKey !== 'rating.outlook') };
  const d = data.docs.find((x) => x.docType === 'RHP')!;
  rhp = { docId: d.docId, fileName: d.fileName };
}, 10 * 60 * 1000);

afterAll(async () => {
  await terminateOcr();
});

const cite = (page: number, excerpt: string): Citation => ({ docId: rhp.docId, fileName: rhp.fileName, docType: 'RHP', page, section: null, excerpt, bbox: null });

/** A made-up run of "Fill gaps with AI": a checked reading of the litigation summary, and nothing found for the post-issue promoter holding (and the outlook, when asked). */
function readingsEvent(outlook = false): EventItem {
  const checked: Omit<AiReading, 'eventId' | 'at'> = {
    fieldId: 'risk.litigation',
    model: 'stand-in',
    outcome: 'checked',
    value: 'Made-up summary: three tax cases against the company',
    unit: 'TEXT',
    answer: { value: 'three tax cases', unit: null, where: 'Outstanding litigation' },
    checks: [{ ok: true, text: 'The quoted passage is on the cited page' }],
    citation: cite(301, 'three tax cases against the company'),
    pages: [{ docId: rhp.docId, page: 301 }],
    attempts: 1,
  };
  const none: Omit<AiReading, 'eventId' | 'at'> = { ...checked, fieldId: 'cap.promoterPostPct', outcome: 'not-found', value: null, unit: 'PCT', answer: { value: null, unit: null, where: null }, checks: [], citation: null, pages: [{ docId: rhp.docId, page: 88 }, { docId: rhp.docId, page: 89 }] };
  const noOutlook = { ...none, fieldId: 'rating.outlook', unit: 'TEXT' as const, pages: [{ docId: rhp.docId, page: 75 }] };
  return { type: 'ai-readings-recorded', fields: { target: { kind: 'case', id: data.caseId }, reason: 'AI search for missing values', payload: { ai: { task: 'fill-gaps' }, readings: outlook ? [checked, none, noOutlook] : [checked, none] } } };
}

/** A made-up blind second reading of the long-term rating that disagrees with the engine's. */
function secondEvent(): EventItem {
  const f = base.fields['rating.longTerm'];
  const rd: Omit<SecondReading, 'eventId' | 'at'> = {
    fieldId: f.id,
    model: 'stand-in',
    mode: 'text',
    page: { docId: f.primary!.citation.docId, page: f.primary!.citation.page! },
    outcome: 'read',
    value: 'BBB',
    unit: 'TEXT',
    answer: { value: 'BBB', unit: null, where: null },
    checks: [{ ok: true, text: 'The quoted passage is on the cited page' }],
    citation: { ...f.primary!.citation },
    attempts: 1,
    engineAtReading: { value: f.value, candidateId: f.primary!.id },
  };
  return { type: 'second-readings-recorded', fields: { target: { kind: 'case', id: data.caseId }, reason: 'Second reading of 1 value', payload: { ai: { task: 'second-reading' }, readings: [rd] } } };
}

/** A made-up second reading of the long-term rating from the page image, which no check can settle; with or without the words it saw next to the figure. */
function imageEvent(quoted: boolean): EventItem {
  const f = base.fields['rating.longTerm'];
  const at = f.primary!.citation;
  const words = 'Made-up rating line: BBB';
  const rd: Omit<SecondReading, 'eventId' | 'at'> = {
    fieldId: f.id,
    model: 'stand-in',
    mode: 'image',
    page: { docId: at.docId, page: at.page! },
    outcome: 'read',
    value: 'BBB',
    unit: 'TEXT',
    answer: { value: 'BBB', unit: null, where: null },
    checks: [],
    citation: quoted ? { ...at, excerpt: words, bbox: null } : null,
    quote: words,
    attempts: 1,
    engineAtReading: { value: f.value, candidateId: f.primary!.id },
  };
  return { type: 'second-readings-recorded', fields: { target: { kind: 'case', id: data.caseId }, reason: 'Second reading of 1 value', payload: { ai: { task: 'second-reading' }, readings: [rd] } } };
}

/** The reference case as the browser holds it: its own events, and a recorder for what is recorded here. */
async function session(seed: EventItem[] = [], d: CaseData = data) {
  const io = { stored: [] as ReviewEvent[] };
  const now = { user: analyst, logBroken: false, earlier: 0 };
  const rec = new EventRecorder(d.events, [], {
    now: () => now,
    show: () => {},
    save: async (l) => {
      io.stored = l;
    },
    clear: async () => {
      io.stored = [];
    },
  });
  if (seed.length) expect((await rec.record(seed, analyst)).ok).toBe(true);
  return {
    rec,
    io,
    result: () => runCase(d, rec.events),
    queue: (u: User) => reviewQueue(runCase(d, rec.events), u.role),
    /** events recorded on another screen, as the given person */
    put: async (u: User, items: EventItem[]) => {
      now.user = u;
      expect((await rec.record(items, u)).ok).toBe(true);
    },
    /** a decision as the screen records it: the events of decide(), as the person signed in */
    act: async (u: User, item: QueueItem, x: Parameters<typeof decide>[2]) => {
      now.user = u;
      const r = await rec.record(decide(runCase(d, rec.events), item, x, u.role, label), u);
      expect(r.ok).toBe(true);
    },
  };
}

const row = (q: ReturnType<typeof reviewQueue>, kind: QueueItem['kind'], fieldId: string) => q.items.find((i) => i.kind === kind && i.fieldId === fieldId)!;

describe('what the queue lists', () => {
  it('lists a checked AI suggestion, a conflict, a low-confidence value and a "not disclosed" candidate, each beside its page', async () => {
    const s = await session([readingsEvent(), secondEvent()]);
    const q = s.queue(analyst);
    expect(q.items.map((i) => `${i.kind} ${i.fieldId}`)).toEqual(['ai-suggestion risk.litigation', 'conflict rating.longTerm', 'low-confidence issuer.group', 'not-disclosed cap.promoterPostPct']);
    expect(q.open.length).toBe(4);
    const ai = row(q, 'ai-suggestion', 'risk.litigation');
    expect([ai.page?.page, ai.readings[0].citation?.excerpt]).toEqual([301, 'three tax cases against the company']);
    const conflict = row(q, 'conflict', 'rating.longTerm');
    expect(conflict.readings.map((r) => [r.value, r.origin, r.proposed])).toEqual([
      ['BBB+', 'source', true],
      ['BBB', 'second-reading', false],
    ]);
    expect(conflict.page?.page).toBe(base.fields['rating.longTerm'].primary!.citation.page);
    const nd = row(q, 'not-disclosed', 'cap.promoterPostPct');
    expect(nd.searched.map((p) => p.page)).toEqual([88, 89]);
    expect(nd.page?.page).toBe(88);
  });

  it('lists a missing critical value with no AI search as "missing", with a page near related values to start from', () => {
    const q = reviewQueue(base, 'analyst');
    const m = row(q, 'missing', 'cap.promoterPostPct');
    expect(m.keys).toMatchObject({ accept: null, edit: 'Enter by hand', notDisclosed: 'Record as not disclosed' });
    expect(m.page?.near).toBe(true);
    // a non-critical value the note uses, never searched for: not a row, counted for "Fill gaps with AI"
    expect(q.items.some((i) => i.fieldId === 'risk.litigation')).toBe(false);
    expect(q.unsearched).toBe(1);
  });

  it('keeps the source of a value read from a spreadsheet cell, which has no page number', () => {
    const r = structuredClone(base);
    const f = r.fields['issuer.group'];
    f.primary = { ...f.primary!, citation: { ...f.primary!.citation, page: null, bbox: null, locator: 'Sheet Made-up, cell B7' } };
    const item = reviewQueue(r, 'analyst').items.find((i) => i.fieldId === 'issuer.group')!;
    expect(item.page).toMatchObject({ docId: f.primary.citation.docId, page: null, locator: 'Sheet Made-up, cell B7' });
  });

  it('gives each role only what it may do: an AI suggestion waits for an analyst, and a viewer decides nothing', async () => {
    const s = await session([readingsEvent(), secondEvent()]);
    const rq = s.queue(reviewer);
    const ai = row(rq, 'ai-suggestion', 'risk.litigation');
    expect([ai.keys.accept, ai.keys.reject, ai.waitingFor]).toEqual([null, null, 'analyst']);
    expect(rq.open.some((i) => i.id === ai.id)).toBe(false);
    expect(row(rq, 'conflict', 'rating.longTerm').keys.reject).toBe(null); // only an analyst records the second reading's value
    expect(s.queue(person('viewer')).open).toEqual([]);
    expect(s.queue(person('approver')).open).toEqual([]);
  });
});

describe('a scripted run through the queue', () => {
  it('clears every row with one reason for the AI suggestions, its own reason for the conflict, and a reviewer for the critical record; every decision is in the audit trail', async () => {
    const s = await session([readingsEvent(true), secondEvent()], noOutlook);
    const before = s.rec.events.length;
    let q = s.queue(analyst);
    expect(q.open.map((i) => `${i.kind} ${i.fieldId}`)).toEqual(['ai-suggestion risk.litigation', 'conflict rating.longTerm', 'low-confidence issuer.group', 'not-disclosed rating.outlook', 'not-disclosed cap.promoterPostPct']);

    // "Accept all checked AI suggestions": one reason, and nothing but the AI suggestions
    const bulk = acceptAllEvents(s.result(), q.open, 'Checked each against its page', label, 'b-test');
    expect(bulk.map((e) => [e.type, e.fields.target?.id])).toEqual([['analyst-input', 'risk.litigation']]);
    expect((await s.rec.record(bulk, analyst)).ok).toBe(true);

    q = s.queue(analyst);
    await s.act(analyst, row(q, 'conflict', 'rating.longTerm'), { action: 'accept', reason: 'The rating letter on the page prints BBB+' });
    q = s.queue(analyst);
    await s.act(analyst, row(q, 'low-confidence', 'issuer.group'), { action: 'accept', reason: 'Checked against the marked line' });
    q = s.queue(analyst);
    await s.act(analyst, row(q, 'not-disclosed', 'cap.promoterPostPct'), { action: 'accept', reason: 'The capital structure gives no post-issue figure', pages: 'RHP pages 88 to 92' });
    q = s.queue(analyst);
    await s.act(analyst, row(q, 'not-disclosed', 'rating.outlook'), { action: 'not-disclosed', reason: 'The rating letter gives no outlook', pages: 'RHP page 75' });

    // the analyst is done; the record of a critical value waits for a reviewer (the holding's exception
    // is not critical: a calculation of it is available, so the analyst's record closes it)
    q = s.queue(analyst);
    expect(q.open).toEqual([]);
    expect(q.items.map((i) => [i.kind, i.fieldId, i.waitingFor])).toEqual([['confirm-not-disclosed', 'rating.outlook', 'reviewer']]);
    const rq = s.queue(reviewer);
    await s.act(reviewer, row(rq, 'confirm-not-disclosed', 'rating.outlook'), { action: 'accept', reason: 'Read page 75: the letter prints no outlook' });
    expect(s.queue(reviewer).items).toEqual([]);
    expect(s.queue(analyst).items).toEqual([]);

    // what was recorded: one event a decision, each with its person and reason, on a sound chain
    const recorded = s.rec.events.slice(before);
    expect(recorded.map((e) => [e.type, e.target?.id, e.actor.name])).toEqual([
      ['analyst-input', 'risk.litigation', analyst.name],
      ['conflict-resolved', 'rating.longTerm', analyst.name],
      ['conflict-resolved', 'issuer.group', analyst.name],
      ['field-not-disclosed', 'cap.promoterPostPct', analyst.name],
      ['field-not-disclosed', 'rating.outlook', analyst.name],
      ['exception-accepted', 'missing:rating.outlook', reviewer.name],
    ]);
    expect(recorded.every((e) => (e.reason ?? '').length >= 5)).toBe(true);
    expect((await verifyStoredChain(s.rec.events)).ok).toBe(true);

    const r = s.result();
    expect([r.fields['risk.litigation'].value, r.fields['risk.litigation'].override?.citation?.page]).toEqual(['Made-up summary: three tax cases against the company', 301]);
    expect([r.fields['rating.longTerm'].value, r.fields['rating.longTerm'].override?.kind]).toEqual(['BBB+', 'selection']);
    expect(r.fields['issuer.group'].override?.kind).toBe('selection');
    expect(r.fields['cap.promoterPostPct'].notDisclosed?.pages).toBe('RHP pages 88 to 92');
    expect(r.exceptions.find((e) => e.id === 'missing:rating.outlook')?.status).toBe('accepted');
  });

  it('never accepts a conflict, a low-confidence value or a missing value in bulk', async () => {
    const s = await session([readingsEvent(), secondEvent()]);
    const q = s.queue(analyst);
    const others = q.open.filter((i) => i.kind !== 'ai-suggestion');
    expect(others.length).toBe(3);
    expect(acceptAllEvents(s.result(), others, 'Checked each against its page', label, 'b-test')).toEqual([]);
    expect(() => acceptAllEvents(s.result(), q.open, 'ok', label, 'b-test')).toThrow(QueueError);
  });
});

describe('each decision', () => {
  it('R rejects an AI suggestion: the reading is kept for the record, never offered again, and the value becomes a "not disclosed" candidate', async () => {
    const s = await session([readingsEvent()]);
    await s.act(analyst, row(s.queue(analyst), 'ai-suggestion', 'risk.litigation'), { action: 'reject', reason: 'The passage is about a subsidiary, not the company' });
    const f = s.result().fields['risk.litigation'];
    expect([f.status, f.aiReading ?? null]).toEqual(['missing', null]);
    expect(s.result().state.declinedReadings['risk.litigation'].map((d) => [d.acceptedBy, d.by, d.reason])).toEqual([[null, analyst.name, 'The passage is about a subsidiary, not the company']]);
    expect(row(s.queue(analyst), 'not-disclosed', 'risk.litigation').why).toMatch(/turned down the AI reading/);
    // a later run that reads the same value again does not offer it
    expect((await s.rec.record([readingsEvent()], analyst)).ok).toBe(true);
    expect(s.queue(analyst).items.some((i) => i.kind === 'ai-suggestion')).toBe(false);
    expect(s.result().exceptions.find((e) => e.id === 'missing:risk.litigation')?.detail).toMatch(/turned down by Priya Sharma: The passage is about a subsidiary/);
  });

  it('ignores a rejection without a reason, or of another reading than the one waiting', async () => {
    const s = await session([readingsEvent()]);
    const waiting = s.result().fields['risk.litigation'].aiReading!;
    const ev = [...s.rec.events];
    ev.push(makeEvent(ev, 'ai-reading-rejected', analyst, { target: { kind: 'field', id: 'risk.litigation' }, reason: '', payload: { readingEventId: waiting.eventId } }));
    ev.push(makeEvent(ev, 'ai-reading-rejected', analyst, { target: { kind: 'field', id: 'risk.litigation' }, reason: 'An older reading', payload: { readingEventId: 'e-older' } }));
    expect(runCase(data, ev).fields['risk.litigation'].aiReading?.outcome).toBe('checked');
    // as for accepting one: the analyst who prepares the case decides on an AI suggestion
    expect(can('analyst', 'ai-reading-rejected')).toBe(true);
    expect(['reviewer', 'approver', 'auditor', 'viewer'].some((r) => can(r as Role, 'ai-reading-rejected'))).toBe(false);
  });

  it('R on a two-way conflict uses the other reading; on an engine-against-AI conflict that is the second reading, recorded with its page', async () => {
    const s = await session([secondEvent()]);
    await s.act(analyst, row(s.queue(analyst), 'conflict', 'rating.longTerm'), { action: 'reject', reason: 'The rating letter prints BBB on this page' });
    const f = s.result().fields['rating.longTerm'];
    expect([f.value, f.override?.kind, f.override?.ai?.task]).toEqual(['BBB', 'analyst-input', 'second-reading']);
    expect(f.override?.citation?.page).toBe(base.fields['rating.longTerm'].primary!.citation.page);
  });

  it('E enters a missing value with the page on the screen as its source; D records it as not disclosed only with the pages checked', async () => {
    const s = await session();
    const m = row(s.queue(analyst), 'missing', 'cap.promoterPostPct');
    expect(() => decide(s.result(), m, { action: 'not-disclosed', reason: 'Not printed anywhere', pages: '' }, 'analyst', label)).toThrow(/pages you checked/);
    expect(() => decide(s.result(), m, { action: 'enter', value: 61.5, source: '', reason: 'Read on the page' }, 'analyst', label)).toThrow(/source/);
    expect(() => decide(s.result(), m, { action: 'enter', value: 61.5, source: 'RHP page 90', reason: '' }, 'analyst', label)).toThrow(/reason/);
    expect(() => decide(s.result(), m, { action: 'accept', reason: 'Nothing to accept here' }, 'analyst', label)).toThrow(QueueError);
    await s.act(analyst, m, { action: 'enter', value: 61.5, source: 'RHP page 90', reason: 'Read in the shareholding table' });
    const f = s.result().fields['cap.promoterPostPct'];
    expect([f.value, f.override?.kind, f.override?.source]).toEqual([61.5, 'analyst-input', 'RHP page 90']);
    expect(s.queue(analyst).items.some((i) => i.fieldId === 'cap.promoterPostPct')).toBe(false);
  });

  it('a reviewer may not record the value of a second reading, nor confirm their own kind of record on a missing value as an analyst', async () => {
    const s = await session([secondEvent()]);
    const c = row(s.queue(reviewer), 'conflict', 'rating.longTerm');
    expect(() => decide(s.result(), c, { action: 'pick', reading: 1, reason: 'The page prints BBB' }, 'reviewer', label)).toThrow(/Only an analyst/);
    expect(decide(s.result(), c, { action: 'pick', reading: 0, reason: 'The page prints BBB+' }, 'reviewer', label).map((e) => e.type)).toEqual(['conflict-resolved']);
    const s2 = await session([readingsEvent(true)], noOutlook);
    await s2.act(analyst, row(s2.queue(analyst), 'not-disclosed', 'rating.outlook'), { action: 'accept', reason: 'No outlook is printed', pages: 'RHP page 75' });
    const confirm = row(s2.queue(analyst), 'confirm-not-disclosed', 'rating.outlook');
    expect(confirm.keys.accept).toBe(null);
    expect(() => decide(s2.result(), confirm, { action: 'accept', reason: 'Confirming my own record' }, 'analyst', label)).toThrow(QueueError);
  });
});

describe('after the review of the queue', () => {
  it('a second reading that disagrees and that no check could settle is a conflict row: both values shown, the value in use kept with A or the reading used with R', async () => {
    const s = await session([imageEvent(true)]);
    const q = s.queue(analyst);
    const c = row(q, 'conflict', 'rating.longTerm');
    expect(c.readings.map((r) => [r.value, r.origin, r.proposed, r.usable])).toEqual([
      [base.fields['rating.longTerm'].value, 'source', true, true],
      ['BBB', 'second-reading', false, true],
    ]);
    expect([c.keys.accept, c.keys.reject]).toEqual(['Keep the value in use', 'Use the second reading instead']);
    expect(s.result().exceptions.find((e) => e.id === 'second-reading:rating.longTerm')?.status).toBe('open');
    await s.act(analyst, c, { action: 'accept', reason: 'The page prints the value in use' });
    expect(s.result().fields['rating.longTerm'].override?.kind).toBe('selection');
    expect(s.result().exceptions.some((e) => e.id === 'second-reading:rating.longTerm')).toBe(false);
    expect(s.queue(analyst).items.some((i) => i.fieldId === 'rating.longTerm')).toBe(false);

    const s2 = await session([imageEvent(true)]);
    await s2.act(analyst, row(s2.queue(analyst), 'conflict', 'rating.longTerm'), { action: 'reject', reason: 'The page image prints BBB' });
    const f = s2.result().fields['rating.longTerm'];
    expect([f.value, f.override?.ai?.task]).toEqual(['BBB', 'second-reading']);

    // on a low-confidence value, the row shows both readings instead of confirming the one in use with the shared reason
    const lc = structuredClone(runCase(data, (await session([imageEvent(true)])).rec.events));
    lc.fields['rating.longTerm'].status = 'low-confidence';
    const rows = reviewQueue(lc, 'analyst').items.filter((i) => i.fieldId === 'rating.longTerm');
    expect(rows.map((i) => [i.kind, i.readings.length])).toEqual([['conflict', 2]]);
  });

  it('a second reading with no words to cite is shown but not offered: R and its pick key are off, and a reviewer is never offered a second reading', async () => {
    const s = await session([imageEvent(false)]);
    const c = row(s.queue(analyst), 'conflict', 'rating.longTerm');
    expect(c.readings.map((r) => r.usable)).toEqual([true, false]);
    expect([c.keys.reject, c.keys.pick]).toEqual([null, true]);
    expect(() => decide(s.result(), c, { action: 'pick', reading: 1, reason: 'The page image prints BBB' }, 'analyst', label)).toThrow(/no quote or page to cite/);
    expect(() => decide(s.result(), c, { action: 'reject', reason: 'The page image prints BBB' }, 'analyst', label)).toThrow(QueueError);

    const t = await session([secondEvent()]);
    expect(row(t.queue(analyst), 'conflict', 'rating.longTerm').readings.map((r) => r.usable)).toEqual([true, true]);
    const rc = row(t.queue(reviewer), 'conflict', 'rating.longTerm');
    expect(rc.readings.map((r) => r.usable)).toEqual([true, false]);
    expect(() => decide(t.result(), rc, { action: 'pick', reading: 1, reason: 'The page prints BBB' }, 'reviewer', label)).toThrow(/Only an analyst/);
  });

  it("a reviewer's confirmation was of the record as it stood: a record withdrawn, or made again, waits for a reviewer again", async () => {
    const s = await session([readingsEvent(true)], noOutlook);
    await s.act(analyst, row(s.queue(analyst), 'not-disclosed', 'rating.outlook'), { action: 'accept', reason: 'No outlook is printed', pages: 'RHP page 75' });
    await s.act(reviewer, row(s.queue(reviewer), 'confirm-not-disclosed', 'rating.outlook'), { action: 'accept', reason: 'Read page 75: no outlook is printed' });
    const gap = () => s.result().exceptions.find((e) => e.id === 'missing:rating.outlook')!;
    expect(gap().status).toBe('accepted');
    await s.put(analyst, [{ type: 'field-not-disclosed', fields: { target: { kind: 'field', id: 'rating.outlook' }, reason: 'Recorded too early', payload: { withdraw: true } } }]);
    expect(gap().status).toBe('open');
    await s.put(analyst, [{ type: 'field-not-disclosed', fields: { target: { kind: 'field', id: 'rating.outlook' }, reason: 'Read the next pages as well', payload: { pages: 'RHP pages 75 and 76' } } }]);
    expect(gap().status).toBe('open');
    const again = row(s.queue(reviewer), 'confirm-not-disclosed', 'rating.outlook');
    expect(again.keys.accept).toBe('Confirm the record');
    expect(again.why).toMatch(/pages 75 and 76/);
  });

  it('a row settled on another screen leaves the queue: a low-confidence value or a gap whose exception a person accepted there', async () => {
    const s = await session();
    const q = s.queue(analyst);
    expect(q.items.map((i) => i.id)).toEqual(expect.arrayContaining(['low-confidence:issuer.group', 'missing:cap.promoterPostPct']));
    const ex = (id: string) => s.result().exceptions.find((e) => e.id === id)!;
    for (const id of ['low-confidence:issuer.group', 'missing:cap.promoterPostPct']) {
      const e = ex(id);
      await s.put(analyst, [{ type: 'exception-accepted', fields: { target: { kind: 'exception', id }, reason: 'Accepted on the Exceptions screen', payload: { type: e.type, severity: e.severity } } }]);
      expect(ex(id).status).toBe('accepted');
    }
    const after = s.queue(analyst);
    expect(after.items.some((i) => i.fieldId === 'issuer.group' || i.fieldId === 'cap.promoterPostPct')).toBe(false);
    expect(after.open.length).toBe(q.open.length - 2);
  });

  it('a decision on a row shown before its value changed is refused: a dialog left open never decides on a newer reading, and one showing is never decided twice', async () => {
    const s = await session([readingsEvent()]);
    const old = row(s.queue(analyst), 'ai-suggestion', 'risk.litigation');
    // a later "Fill gaps with AI" run reads the value again, differently
    const newer = readingsEvent();
    const rs = (newer.fields.payload as { readings: Omit<AiReading, 'eventId' | 'at'>[] }).readings;
    rs[0] = { ...rs[0], value: 'Made-up summary: four tax cases against the company' };
    await s.put(analyst, [newer]);
    expect(s.result().fields['risk.litigation'].aiReading?.value).toBe('Made-up summary: four tax cases against the company');
    expect(() => decide(s.result(), old, { action: 'reject', reason: 'The passage is about a subsidiary' }, 'analyst', label)).toThrow(StaleRowError);
    expect(() => decide(s.result(), old, { action: 'accept', reason: 'Checked against its page' }, 'analyst', label)).toThrow(StaleRowError);
    expect(acceptAllEvents(s.result(), [old], 'Checked against its page', label, 'b-test')).toEqual([]);
    const fresh = row(s.queue(analyst), 'ai-suggestion', 'risk.litigation');
    expect(rowKey(fresh)).not.toBe(rowKey(old));
    expect(acceptAllEvents(s.result(), [fresh], 'Checked against its page', label, 'b-test').length).toBe(1);

    const t = await session();
    const lc = row(t.queue(analyst), 'low-confidence', 'issuer.group');
    await t.act(analyst, lc, { action: 'accept', reason: 'Checked against the marked line' });
    expect(() => decide(t.result(), lc, { action: 'accept', reason: 'Checked against the marked line' }, 'analyst', label)).toThrow(StaleRowError);
  });

  it('a missing policy threshold reaches the analyst, who settles it on the Policy screen; the queue records nothing for it', () => {
    const r = runCase({ ...data, candidates: data.candidates.filter((c) => c.fieldKey !== 'pol.minMcap') });
    const q = reviewQueue(r, 'analyst');
    const p = q.open.find((i) => i.fieldId === 'pol.minMcap')!;
    expect(p.keys).toEqual({ accept: null, reject: null, edit: null, notDisclosed: null, pick: false, retry: false, policy: 'Open the Policy screen' });
    expect(() => decide(r, p, { action: 'enter', value: 1, source: 'Policy page 1', reason: 'Read in the policy' }, 'analyst', label)).toThrow(QueueError);
    const rq = reviewQueue(r, 'reviewer');
    expect(rq.open.some((i) => i.fieldId === 'pol.minMcap')).toBe(false);
    expect(rq.items.find((i) => i.fieldId === 'pol.minMcap')?.waitingFor).toBe('analyst');
  });

  it('a second reading of a value the engine is not sure of stays until both questions are settled: the reading, and the value itself', async () => {
    const lc = structuredClone((await session([imageEvent(true)])).result());
    lc.fields['rating.longTerm'].status = 'low-confidence';
    const sr = lc.exceptions.find((e) => e.id === 'second-reading:rating.longTerm')!;
    sr.status = 'accepted';
    lc.exceptions.push({ ...sr, id: 'low-confidence:rating.longTerm', type: 'low-confidence', status: 'open' });
    const rows = () => reviewQueue(lc, 'analyst').items.filter((i) => i.fieldId === 'rating.longTerm');
    expect(rows().map((i) => i.kind)).toEqual(['conflict']);
    lc.exceptions.find((e) => e.id === 'low-confidence:rating.longTerm')!.status = 'accepted';
    expect(rows()).toEqual([]);
  });

  it('a gap accepted as it stood, with no "not disclosed" record, stays accepted when a record is made and then withdrawn', async () => {
    const s = await session([], noOutlook);
    const gap = () => s.result().exceptions.find((e) => e.id === 'missing:rating.outlook')!;
    await s.put(reviewer, [{ type: 'exception-accepted', fields: { target: { kind: 'exception', id: 'missing:rating.outlook' }, reason: 'Accepted as it is: the letter gives no outlook', payload: { type: gap().type, severity: gap().severity } } }]);
    expect(gap().status).toBe('accepted');
    const nd = (payload: Record<string, unknown>, reason: string): EventItem => ({ type: 'field-not-disclosed', fields: { target: { kind: 'field', id: 'rating.outlook' }, reason, payload } });
    await s.put(analyst, [nd({ pages: 'RHP page 75' }, 'No outlook is printed')]);
    await s.put(analyst, [nd({ withdraw: true }, 'Recorded too early')]);
    expect(gap().status).toBe('accepted');
  });

  it('a page the AI search read without finding the value is marked as such, and the entry form does not take it as the source', async () => {
    const s = await session([readingsEvent()]);
    const nd = row(s.queue(analyst), 'not-disclosed', 'cap.promoterPostPct');
    expect([nd.page?.page, nd.page?.searched]).toEqual([88, true]);
    expect(sourcePrefill(nd.page, { docId: rhp.docId, page: 88 }, 'RHP page 88')).toBe(null);
    expect(sourcePrefill(nd.page, { docId: rhp.docId, page: 89 }, 'RHP page 89')).toBe('RHP page 89');
    // a page where the value was read is not marked
    expect(row(s.queue(analyst), 'ai-suggestion', 'risk.litigation').page?.searched).toBeUndefined();
  });

  it('a policy threshold the engine is not sure of, or whose sources disagree, is also settled on the Policy screen', () => {
    const p = Object.values(base.fields).find((f) => f.fieldKey === 'pol.minMcap')!;
    for (const status of ['low-confidence', 'conflict'] as const) {
      const r = structuredClone(base);
      r.fields[p.id].status = status;
      const it = reviewQueue(r, 'analyst').open.find((i) => i.fieldId === p.id)!;
      expect([it.kind, it.keys.policy, it.keys.accept, it.keys.edit, it.readings.every((x) => !x.usable)]).toEqual([status, 'Open the Policy screen', null, null, true]);
      expect(() => decide(r, it, { action: 'accept', reason: 'Checked against the policy page' }, 'analyst', label)).toThrow(QueueError);
    }
  });

  it('says whether a "not disclosed" record still needs a reviewer: not when a calculation stands in for the value', () => {
    expect(row(reviewQueue(base, 'analyst'), 'missing', 'cap.promoterPostPct').checker).toBe(false);
    const r = runCase(noOutlook);
    expect(row(reviewQueue(r, 'analyst'), 'missing', 'rating.outlook').checker).toBe(true);
    expect(row(reviewQueue(r, 'reviewer'), 'missing', 'rating.outlook').checker).toBe(false);
  });

  it('R on a two-source conflict uses the other source, never a reading set aside; R on a low-confidence value records a correction', async () => {
    const r = structuredClone(base);
    const f = r.fields['rating.longTerm'];
    const c1 = f.primary!;
    const other = r.docs.find((d) => d.docId !== c1.citation.docId && d.confidentiality === 'PUBLIC')!;
    const c2 = { ...c1, id: 'made-up-2', value: 'A-', citation: { ...c1.citation, docId: other.docId, fileName: other.fileName, page: 3 } };
    const c3 = { ...c2, id: 'made-up-3', citation: { ...c2.citation, page: 4 } };
    f.candidates = [c1, c3, c2];
    f.setAside = [{ candidateId: 'made-up-3', reason: 'ocr-outlier', detail: 'Made-up' }];
    f.status = 'conflict';
    f.value = null;
    f.conflict = { values: [{ value: c1.value, candidateIds: [c1.id], sources: ['RHP'] }, { value: 'A-', candidateIds: ['made-up-3', 'made-up-2'], sources: ['Other'] }], proposedCandidateId: c1.id, material: true };
    const c = reviewQueue(r, 'analyst').items.find((i) => i.fieldId === 'rating.longTerm')!;
    expect(c.readings.map((x) => [x.value, x.candidateId, x.proposed])).toEqual([
      [c1.value, c1.id, true],
      ['A-', 'made-up-2', false],
    ]);
    expect(c.keys.reject).toBe('Use the other value instead');
    const evs = decide(r, c, { action: 'reject', reason: 'The other source is the later one' }, 'analyst', label);
    expect(evs.map((e) => [e.type, e.fields.payload?.candidateId, e.fields.payload?.confirm])).toEqual([['conflict-resolved', 'made-up-2', false]]);

    const s = await session();
    await s.act(analyst, row(s.queue(analyst), 'low-confidence', 'issuer.group'), { action: 'enter', value: 'Made-up Group', source: 'RHP page 1', reason: 'The page names a group' });
    const g = s.result().fields['issuer.group'];
    expect([g.value, g.override?.kind, s.rec.events.at(-1)?.type]).toEqual(['Made-up Group', 'correction', 'field-corrected']);
  });

  it('a reviewer\'s "Accept all" accepts nothing: only an analyst uses an AI reading', async () => {
    const s = await session([readingsEvent()]);
    expect(acceptAllEvents(s.result(), s.queue(reviewer).items, 'Checked each against its page', label, 'b-test')).toEqual([]);
  });
});

// "Fill gaps with AI" on the case screen (src/app): the event log as this browser records it, who
// a run's readings are recorded as, what is kept when they cannot be recorded, which models may run,
// and what the screen says about requests that failed. No page is needed: the events, the people
// and the messages are made up.

import { describe, expect, it } from 'vitest';
import { EventRecorder, type EventItem, type RecorderNow } from '../src/app/recorder';
import { recordRun, runCounts, runGate, runSummary } from '../src/app/ai/runRecord';
import { PRICES, type FillProgress } from '../src/engine/ai/fill';
import { sealEvents, verifyStoredChain } from '../src/engine/output/audit';
import { DEMO_USERS, makeEvent } from '../src/engine/review/events';
import type { ReviewEvent, Role, User } from '../src/engine/types';

const person = (role: Role): User => DEMO_USERS.find((u) => u.role === role)!;
const analyst = person('analyst');
const reviewer = person('reviewer');
const approver = person('approver');
const system = { id: 'system', name: 'System', role: 'system' as const };
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

/** A made-up run's readings event, and a person's acceptance of one value. */
const READINGS: EventItem = { type: 'ai-readings-recorded', fields: { target: { kind: 'case', id: 'case-x' }, reason: 'AI search for 3 missing values', payload: { ai: { task: 'fill-gaps' }, readings: [{ fieldId: 'kpi.made_up' }] } } };
const ACCEPT: EventItem = { type: 'analyst-input', fields: { target: { kind: 'field', id: 'kpi.made_up' }, before: null, after: 17, reason: 'Read against the page' } };

/** A recorder on a made-up case log, with storage that takes the given time for each save in turn. */
async function setUp(user: User, saveMs: number[] = []) {
  const base = await sealEvents([], [makeEvent([], 'pipeline-run', system, {})]);
  const now: RecorderNow = { user, logBroken: false, earlier: 0 };
  const io = { shown: [] as ReviewEvent[], stored: [] as ReviewEvent[], saves: 0, failSave: null as string | null };
  const rec = new EventRecorder(base, [], {
    now: () => now,
    show: (l) => {
      io.shown = l;
    },
    save: async (l) => {
      const ms = saveMs[io.saves++] ?? 0;
      if (ms) await wait(ms);
      if (io.failSave) throw new Error(io.failSave);
      io.stored = l;
    },
    clear: async () => {
      await wait(1);
      io.stored = [];
    },
  });
  return { base, now, io, rec, recordAs: (as: User, items: EventItem[]) => rec.record(items, as) };
}

describe('the event log of a case in this browser (record-10)', () => {
  it('records two calls that overlap one after the other: each its own number, chained, on screen and in storage', async () => {
    // a person's Accept whose save is slow, and the end of a run that records while it is saved
    const { base, io, rec } = await setUp(analyst, [5, 1]);
    const [a, b] = await Promise.all([rec.record([ACCEPT], analyst), rec.record([READINGS], analyst)]);
    expect(a.ok && b.ok).toBe(true);
    const [ea, eb] = [a.ok ? a.events[0] : null, b.ok ? b.events[0] : null];
    expect([ea?.seq, eb?.seq]).toEqual([2, 3]);
    expect(eb?.seal?.prevHash).toBe(ea?.seal?.hash);
    expect(io.shown.map((e) => e.type)).toEqual(['analyst-input', 'ai-readings-recorded']);
    expect(io.stored.map((e) => e.type)).toEqual(['analyst-input', 'ai-readings-recorded']);
    expect((await verifyStoredChain([...base, ...io.stored])).ok).toBe(true);
  });

  it('builds on what was recorded before, not on the log as it was when the call was made', async () => {
    const { io, rec } = await setUp(analyst, [3, 3, 3]);
    const all = await Promise.all([rec.record([ACCEPT], analyst), rec.record([READINGS], analyst), rec.record([ACCEPT, ACCEPT], analyst)]);
    expect(all.every((r) => r.ok)).toBe(true);
    expect(io.stored.map((e) => e.seq)).toEqual([2, 3, 4, 5]);
    expect(rec.events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
  });

  it('clears the log only after a record in flight is saved, and leaves nothing of it behind', async () => {
    const { io, rec } = await setUp(analyst, [5]);
    const recorded = rec.record([READINGS], analyst);
    const cleared = rec.reset();
    await Promise.all([recorded, cleared]);
    expect(io.shown).toEqual([]);
    expect(io.stored).toEqual([]);
    expect(rec.events.map((e) => e.type)).toEqual(['pipeline-run']);
  });

  it('records all the events of a call or none: a save that fails changes nothing, and the next call goes on', async () => {
    const { io, rec } = await setUp(analyst);
    io.failSave = 'The browser storage is full';
    await expect(rec.record([ACCEPT, ACCEPT], analyst)).rejects.toThrow('The browser storage is full');
    expect(rec.events.map((e) => e.seq)).toEqual([1]);
    expect(io.shown).toEqual([]);
    io.failSave = null;
    const r = await rec.record([READINGS], analyst);
    expect(r.ok && r.events[0].seq).toBe(2);
  });
});

describe('who a run is recorded as (record-8, rules-8)', () => {
  it('records a run as the person who started it, never as someone signed in when it ends', async () => {
    const { now, io, recordAs } = await setUp(analyst);
    // the analyst starts the run; the reviewer, who may record readings too, is signed in when it ends
    now.user = reviewer;
    const kept = await recordRun(recordAs, analyst, READINGS, 1);
    expect(io.stored).toEqual([]);
    expect(kept).not.toBeNull();
    expect(kept?.by.id).toBe(analyst.id);
    expect(kept?.event).toBe(READINGS);
    expect(kept?.why).toContain(analyst.name);
    expect(kept?.why).toContain(reviewer.name);
    // once the analyst is back, the kept readings are saved as the analyst
    now.user = analyst;
    expect(await recordRun(recordAs, kept!.by, kept!.event, kept!.readings)).toBeNull();
    expect(io.stored.map((e) => [e.type, e.actor.id])).toEqual([['ai-readings-recorded', analyst.id]]);
  });

  it('keeps the readings, with the reason, when the run ends with a person signed in who may not record them', async () => {
    const { now, io, recordAs } = await setUp(analyst);
    now.user = approver;
    const kept = await recordRun(recordAs, analyst, READINGS, 4);
    expect(io.stored).toEqual([]);
    expect(kept).toMatchObject({ by: analyst, readings: 4 });
    expect(kept?.why).toContain(approver.name);
  });

  it('keeps the readings, with the reason, when the log is found broken or earlier actions are set aside', async () => {
    const broken = await setUp(analyst);
    broken.now.logBroken = true;
    const k1 = await recordRun(broken.recordAs, analyst, READINGS, 2);
    expect(broken.io.stored).toEqual([]);
    expect(k1?.why).toMatch(/hash/);
    const aside = await setUp(analyst);
    aside.now.earlier = 3;
    const k2 = await recordRun(aside.recordAs, analyst, READINGS, 2);
    expect(aside.io.stored).toEqual([]);
    expect(k2?.why).toMatch(/earlier copy/);
  });

  it('keeps the readings, with the error, when saving them fails', async () => {
    const { io, recordAs } = await setUp(analyst);
    io.failSave = 'The browser storage is full';
    const kept = await recordRun(recordAs, analyst, READINGS, 2);
    expect(kept?.why).toContain('The browser storage is full');
    io.failSave = null;
    expect(await recordRun(recordAs, kept!.by, kept!.event, kept!.readings)).toBeNull();
    expect(io.stored.map((e) => e.seq)).toEqual([2]);
  });

  it('records nothing for a run that read nothing', async () => {
    const { io, recordAs } = await setUp(analyst);
    expect(await recordRun(recordAs, analyst, READINGS, 0)).toBeNull();
    expect(io.stored).toEqual([]);
  });

  it('refuses, with the reason, an action of a role that may not take it', async () => {
    const { io, rec } = await setUp(approver);
    const r = await rec.record([ACCEPT], approver);
    expect(r.ok).toBe(false);
    expect(r.ok ? '' : r.why).toContain(approver.name);
    expect(io.stored).toEqual([]);
  });
});

describe('which models may run (rules-10)', () => {
  const [priced] = Object.keys(PRICES);
  it('refuses a model with no list price, as the command line does', () => {
    const g = runGate('made-up-model-without-a-price', '5');
    expect(g.ok).toBe(false);
    expect(g.ok ? '' : g.why).toMatch(/list price/);
  });
  it('runs a priced model only with a cost limit above zero', () => {
    expect(runGate(priced, '5')).toEqual({ ok: true, price: PRICES[priced], limitUsd: 5 });
    for (const bad of ['0', '-1', 'five', '']) expect(runGate(priced, bad).ok).toBe(false);
  });
});

describe('what the screen says about requests that failed (record-7, the screen)', () => {
  const p: FillProgress = { fields: 9, requestsPlanned: 4, requestsDone: 4, checked: 3, failedCheck: 1, notFound: 2, errors: 3, firstError: 'The model service is busy (made-up message)', inputTokens: 0, outputTokens: 0, costUsd: null, elapsedMs: 0, stopped: null };
  it('counts the values whose request failed, with the first error', () => {
    expect(runCounts(p)).toBe('3 read and checked, 1 failed a check, 2 not found, 3 not read: the request failed (The model service is busy (made-up message))');
    expect(runSummary(p)).toContain('3 not read: the request failed (The model service is busy (made-up message)), of 9 values asked for.');
  });
  it('says nothing of failed requests when none failed', () => {
    const ok = { ...p, errors: 0, firstError: undefined };
    expect(runSummary(ok)).toBe('3 read and checked, 1 failed a check, 2 not found, of 9 values asked for.');
  });
});

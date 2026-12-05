// Unit tests for the pieces the rest of the engine relies on: number parsing for Indian offer
// documents, formatting, rating order, OCR date repair, precision-aware agreement, the review
// event log (replay, maker-checker, approvals going out of date) and the audit hash chain.

import { describe, expect, it } from 'vitest';
import { agreesAtPrecision, fmtCrore, fmtIndian, fmtPct, parseNumber, round } from '../src/engine/util/numbers';
import { checkWeekdayDate } from '../src/engine/util/dates';
import { fmtValue } from '../src/engine/resolve/reconcile';
import { ratingRank } from '../src/engine/policy/engine';
import { DEMO_USERS, can, makeEvent, makerCheckerConflict, replay } from '../src/engine/review/events';
import { DEFAULT_PARAMS } from '../src/engine/params';
import { canonicalJson, hashChain, sealEvents, verifyChain, verifyStoredChain } from '../src/engine/output/audit';
import { canSee, maxLevel } from '../src/engine/security/access';
import type { ReviewEvent } from '../src/engine/types';

const [analyst, reviewer, approver, auditor, viewer] = DEMO_USERS;

describe('number parsing', () => {
  it('reads Indian and western digit grouping', () => {
    expect(parseNumber('1,21,74,046').value).toBe(12174046);
    expect(parseNumber('12,174,046').value).toBe(12174046);
    expect(parseNumber('3,743.49').value).toBe(3743.49);
  });
  it('reads brackets as negatives, dashes as nil and keeps the disclosed decimals', () => {
    const n = parseNumber('(177.37)');
    expect(n.value).toBe(-177.37);
    expect(n.negative).toBe(true);
    expect(n.decimals).toBe(2);
    expect(parseNumber('-').isDash).toBe(true);
    expect(parseNumber('N.A.').isNA).toBe(true);
    expect(parseNumber('N.A.').value).toBeNull();
  });
  it('strips currency and footnote markers', () => {
    expect(parseNumber('₹ 700').value).toBe(700);
    expect(parseNumber('508.80*').value).toBe(508.8);
    expect(parseNumber('28.85%').isPercent).toBe(true);
    expect(parseNumber('28.85%').value).toBe(28.85);
  });
});

describe('formatting', () => {
  it('rounds half away from zero without binary artefacts', () => {
    expect(round(2.675, 2)).toBe(2.68);
    expect(round(-2.675, 2)).toBe(-2.68);
  });
  it('formats rupees in crore with Indian grouping and negatives in brackets', () => {
    expect(fmtCrore(40097500000)).toBe('₹4,009.75 cr');
    expect(fmtIndian(-1773700000 / 1e7)).toBe('(177.37)');
    expect(fmtPct(0.49883, 4)).toBe('0.4988%');
  });
  it('shows a computed value in exception text without long decimals or a sign after the rupee mark', () => {
    expect(fmtValue(14.564061024299038, 'PCT')).toBe('14.5641%');
    expect(fmtValue(15, 'PCT')).toBe('15%');
    expect(fmtValue(81.62, 'TIMES')).toBe('81.62x');
    expect(fmtValue(-130370000, 'INR')).toBe('-₹13.037 cr');
    expect(fmtValue(320000000, 'INR')).toBe('₹32 cr');
  });
});

describe('precision-aware agreement', () => {
  it('treats figures as equal at the coarser disclosed precision', () => {
    // ₹852.09 crore vs ₹8,520.92 million: 852.09 vs 852.092 at 2 decimals
    expect(agreesAtPrecision(852.09, 852.092, 2, 3)).toBe(true);
    expect(agreesAtPrecision(81.62, 84.62, 2, 2)).toBe(false);
  });
});

describe('credit rating order', () => {
  it('orders the long-term scale and reads agency prefixes', () => {
    const bbbMinus = ratingRank('BBB-')!;
    expect(ratingRank('CRISIL BBB+/Stable')!).toBeLessThan(bbbMinus);
    expect(ratingRank('ICRA A-')!).toBeLessThan(bbbMinus);
    expect(ratingRank('BB+')!).toBeGreaterThan(bbbMinus);
    expect(ratingRank('IND AA')).toBe(2);
    expect(ratingRank('not rated')).toBeNull();
  });
});

describe('OCR date repair with the printed weekday', () => {
  it('accepts a date that falls on its weekday', () => {
    const r = checkWeekdayDate('BID/OFFER OPENS ON THURSDAY, OCTOBER 15, 2026');
    expect(r.iso).toBe('2026-10-15');
    expect(r.consistent).toBe(true);
  });
  it('repairs a single misread digit only when exactly one correction fits', () => {
    // "OCTOBER 13" printed with WEDNESDAY: only the 14th is a Wednesday one edit away
    const r = checkWeekdayDate('ANCHOR BID DATE: WEDNESDAY, OCTOBER 13, 2026');
    expect(r.consistent).toBe(false);
    expect(r.iso).toBe('2026-10-14');
  });
});

describe('roles and access', () => {
  it('limits actions by role', () => {
    expect(can('analyst', 'conflict-resolved')).toBe(true);
    expect(can('analyst', 'section-approved')).toBe(false);
    expect(can('reviewer', 'section-approved')).toBe(true);
    expect(can('approver', 'note-approved')).toBe(true);
    expect(can('auditor', 'field-corrected')).toBe(false);
    expect(can('viewer', 'export')).toBe(false);
  });
  it('lets the business viewer see public and internal data only', () => {
    expect(canSee('viewer', 'INTERNAL')).toBe(true);
    expect(canSee('viewer', 'CONFIDENTIAL')).toBe(false);
    expect(canSee('analyst', 'RESTRICTED')).toBe(true);
    expect(maxLevel('PUBLIC', 'CONFIDENTIAL', 'INTERNAL')).toBe('CONFIDENTIAL');
  });
});

function log(): ReviewEvent[] {
  const ev: ReviewEvent[] = [];
  const add = (type: ReviewEvent['type'], who: (typeof DEMO_USERS)[number], fields: Partial<ReviewEvent>) => ev.push(makeEvent(ev, type, who, { at: `2026-10-14T1${ev.length % 10}:00:00+05:30`, ...fields }));
  add('conflict-resolved', analyst, { target: { kind: 'field', id: 'val.peerPeAvg' }, after: 81.62, reason: 'Recomputed from the peer table', payload: { unit: 'TIMES', candidateId: 'c1' } });
  add('narrative-edited', analyst, { target: { kind: 'section', id: 'recommendation' }, after: 'Apply for 18 crore', reason: 'Recommendation' });
  add('note-submitted', analyst, { target: { kind: 'note', id: 'case' } });
  add('section-approved', reviewer, { target: { kind: 'section', id: 'valuation' } });
  add('note-approved', approver, { target: { kind: 'note', id: 'case' } });
  return ev;
}

describe('review event log', () => {
  it('rebuilds the case state by replaying events', () => {
    const s = replay(DEFAULT_PARAMS, log());
    expect(s.overrides['val.peerPeAvg'].kind).toBe('selection');
    expect(s.overrides['val.peerPeAvg'].by).toBe(analyst.name);
    expect(s.narrative['recommendation'].text).toBe('Apply for 18 crore');
    expect(s.sections['valuation'].status).toBe('approved');
    expect(s.note.status).toBe('approved');
    expect(s.version).toBe(5);
  });
  it('flags maker-checker: whoever changed a value cannot approve the section using it', () => {
    const ev = log();
    expect(makerCheckerConflict(ev, analyst.id, ['val.peerPeAvg'])).toEqual(['val.peerPeAvg']);
    expect(makerCheckerConflict(ev, reviewer.id, ['val.peerPeAvg'])).toEqual([]);
  });
  it('returns an approved note to draft when its content changes', () => {
    const ev = log();
    ev.push(makeEvent(ev, 'field-corrected', reviewer, { target: { kind: 'field', id: 'fin.pat@FY2026' }, after: 508800000, reason: 'test' }));
    const s = replay(DEFAULT_PARAMS, ev);
    expect(s.note.status).toBe('draft');
    expect(s.note.comment).toMatch(/Changed after approval/);
    expect(s.changes.fields['fin.pat@FY2026']).toBe(6);
  });
  it('keeps the note approved for comments and exports', () => {
    const ev = log();
    ev.push(makeEvent(ev, 'comment-added', auditor, { reason: 'Reviewed' }));
    ev.push(makeEvent(ev, 'export', auditor, {}));
    expect(replay(DEFAULT_PARAMS, ev).note.status).toBe('approved');
  });
  it('removes a reviewer value when its exception is reopened', () => {
    const ev = log();
    ev.push(makeEvent(ev, 'exception-reopened', reviewer, { target: { kind: 'exception', id: 'conflict:val.peerPeAvg' }, reason: 'Recheck', payload: { fieldId: 'val.peerPeAvg' } }));
    expect(replay(DEFAULT_PARAMS, ev).overrides['val.peerPeAvg']).toBeUndefined();
  });
});

describe('case versions', () => {
  it('moves the case version on a change but not when outputs are generated', () => {
    const ev = log();
    const v = ev[ev.length - 1].version;
    ev.push(makeEvent(ev, 'outputs-generated', analyst, { target: { kind: 'case', id: 'c' } }));
    ev.push(makeEvent(ev, 'export', analyst, { target: { kind: 'case', id: 'c' } }));
    expect(ev.slice(-2).map((e) => e.version)).toEqual([v, v]);
    expect(ev.slice(-2).map((e) => e.seq)).toEqual([ev.length - 1, ev.length]);
    ev.push(makeEvent(ev, 'comment-added', reviewer, { reason: 'Check the peers' }));
    expect(ev[ev.length - 1].version).toBe(v + 1);
    expect(replay(DEFAULT_PARAMS, ev).version).toBe(v + 1);
  });
});

describe('audit hash chain', () => {
  it('canonical JSON does not depend on key order', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { f: 1, e: 2 }] } })).toBe(canonicalJson({ a: { c: [3, { e: 2, f: 1 }], d: 2 }, b: 1 }));
  });
  it('verifies an intact chain and finds the first altered event', async () => {
    const chain = await hashChain(log());
    expect(chain[0].prevHash).toBe('0'.repeat(64));
    expect(chain[1].prevHash).toBe(chain[0].hash);
    expect((await verifyChain(chain)).ok).toBe(true);
    const tampered = chain.map((c) => ({ ...c, event: { ...c.event } }));
    tampered[2].event.reason = 'edited later';
    const v = await verifyChain(tampered);
    expect(v.ok).toBe(false);
    expect(v.brokenAt).toBe(tampered[2].event.seq); // reported as the event's sequence number
  });
  it('detects a removed event', async () => {
    const chain = await hashChain(log());
    const v = await verifyChain([chain[0], ...chain.slice(2)]);
    expect(v.ok).toBe(false);
  });

  // The audit view checks the links stored when each event was recorded. Working the chain out
  // again from the stored events and checking it against itself would pass whatever was edited.
  it('stores a link on each event when it is recorded, over the event without its link', async () => {
    const events = log();
    const sealed = await sealEvents([], events);
    const chain = await hashChain(events);
    expect(sealed.map((e) => e.seal)).toEqual(chain.map((c) => ({ prevHash: c.prevHash, hash: c.hash })));
    expect((await verifyStoredChain(sealed)).ok).toBe(true);
    // appending one more event continues the stored chain
    const more = makeEvent(sealed, 'comment-added', reviewer, { at: '2026-10-15T10:00:00+05:30', reason: 'Looks fine' });
    const [next] = await sealEvents(sealed, [more]);
    expect(next.seal!.prevHash).toBe(sealed[sealed.length - 1].seal!.hash);
    expect((await verifyStoredChain([...sealed, next])).ok).toBe(true);
  });
  it('finds an event edited after it was recorded', async () => {
    const sealed = await sealEvents([], log());
    const edited = sealed.map((e) => ({ ...e }));
    edited[2].reason = 'edited later';
    const v = await verifyStoredChain(edited);
    expect(v).toEqual({ ok: false, brokenAt: edited[2].seq, unsealed: [] });
    // a later event added on top of the edited log does not hide the edit
    const [next] = await sealEvents(edited, [makeEvent(edited, 'comment-added', reviewer, { at: '2026-10-15T10:00:00+05:30' })]);
    expect((await verifyStoredChain([...edited, next])).brokenAt).toBe(edited[2].seq);
  });
  it('finds an event removed after it was recorded', async () => {
    const sealed = await sealEvents([], log());
    const v = await verifyStoredChain([...sealed.slice(0, 2), ...sealed.slice(3)]);
    expect(v.ok).toBe(false);
    expect(v.brokenAt).toBe(sealed[3].seq);
  });
  it('reports events that have no stored link instead of passing them', async () => {
    const sealed = await sealEvents([], log());
    const { seal: _drop, ...bare } = sealed[4];
    const v = await verifyStoredChain([...sealed.slice(0, 4), bare]);
    expect(v).toEqual({ ok: false, brokenAt: bare.seq, unsealed: [bare.seq] });
  });
});

void viewer;

// A complete IC note on any IPO (WP5): what makes a section count as populated, on the Tonbo
// reference case. The tests check the note's structure, not the case's figures.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { terminateOcr, useNodePlatform } from '../src/cli/nodePlatform';
import { buildCaseData } from '../src/cli/buildCase';
import { runCase, type CaseData, type CaseResult } from '../src/engine/pipeline';
import { buildNote } from '../src/engine/note/build';
import { DEMO_USERS, makeEvent } from '../src/engine/review/events';
import type { FieldRecord, MetricRecord } from '../src/engine/types';

let data: CaseData;
let r: CaseResult;

beforeAll(async () => {
  useNodePlatform();
  data = (await buildCaseData('data/cases/tonbo.case.json', () => {})).data;
  r = runCase(data);
}, 10 * 60 * 1000);

afterAll(async () => {
  await terminateOcr();
});

const section = (res: { note: { sections: { id: string }[] } }, id: string) => res.note.sections.find((s) => s.id === id) as CaseResult['note']['sections'][number];

/** The note of the case with some fields made missing, as if no document printed them. */
function noteWithout(ids: string[], uncomputed: string[] = []) {
  const fields: Record<string, FieldRecord> = { ...r.fields };
  for (const id of ids) fields[id] = { ...fields[id], status: 'missing', value: null, primary: null, candidates: [], confidence: 0 } as FieldRecord;
  const metrics: Record<string, MetricRecord> = { ...r.metrics };
  for (const id of uncomputed) metrics[id] = { ...metrics[id], status: 'missing-input', value: null } as MetricRecord;
  return buildNote({ data, docs: r.docs, params: r.params, state: r.state, fields, metrics, policy: r.policy, exceptions: r.exceptions, periods: r.resolved.periods, checks: r.checks });
}

describe('the analyst recommendation section', () => {
  it('carries the figures of the proposal and what stands before a decision, and leaves the recommendation to the analyst', () => {
    const s = section(r, 'recommendation');
    expect(s.populated).toBe(true);
    // the proposal: amount, shares, bid price, the application category and the indicative policy outcome
    expect(s.calculatedFacts.map((i) => i.refs[0])).toEqual(expect.arrayContaining(['metric:proposedInvestment', 'metric:proposedShares', 'metric:bidPrice']));
    expect(s.verifiedFacts.map((i) => i.text)).toContain(`Application category: ${r.params.bidCategory}`);
    expect(s.calculatedFacts.some((i) => i.label === 'policy-check' && i.text === r.policy.summary.indicativeOutcome)).toBe(true);
    // every breach with the approval it needs, every check not settled, every open critical exception
    const t = s.tables.find((x) => x.id === 'decision-points')!;
    const breaches = r.policy.records.filter((x) => x.mandatory && x.status === 'fail');
    const critical = r.exceptions.filter((e) => e.status === 'open' && e.severity === 'critical');
    expect(t.rows.filter((x) => x.cells[0] === 'Policy breach')).toHaveLength(breaches.length);
    for (const b of breaches) expect(t.rows.some((x) => x.cells[1].includes(b.clause) && /IC exception approval/.test(x.cells[2]))).toBe(true);
    expect(t.rows.filter((x) => x.cells[0] === 'Open critical exception')).toHaveLength(critical.length);
    // the decision is not made, and is not counted as a gap in the documents
    expect(s.narrative).toHaveLength(0);
    expect(s.missing).toEqual(['Analyst recommendation and rationale: to be written by the analyst; the system does not make investment decisions']);
  });

  it('shows the analyst recommendation once it is written, and then lists nothing as pending', () => {
    const ev = [...data.events];
    ev.push(makeEvent(ev, 'narrative-edited', DEMO_USERS[0], { target: { kind: 'section', id: 'recommendation' }, after: 'Apply for the proposed amount.', reason: 'Recommendation' }));
    const s = section(runCase(data, ev), 'recommendation');
    expect(s.narrative.map((i) => [i.label, i.text])).toEqual([['analyst-input', 'Apply for the proposed amount.']]);
    expect(s.missing).toEqual([]);
    expect(s.populated).toBe(true);
  });
});

describe('a fact the documents do not print but the engine calculates', () => {
  it('counts as present, labelled as calculated, with its formula and inputs, and is shown once', () => {
    const m = r.metrics['peerPeAvgComputed'];
    expect(m.status).toBe('ok');
    const s = noteWithout(['val.peerPeAvg']).sections.find((x) => x.id === 'valuation')!;
    const item = s.calculatedFacts.find((i) => i.refs.includes('val.peerPeAvg'))!;
    expect(item.status).toBe('calculated, not stated in the documents');
    expect(item.text).toContain(`Formula: ${m.formula}`);
    expect(item.text).toContain('Inputs: ');
    expect(item.citations.length).toBeGreaterThan(0);
    expect(s.calculatedFacts.filter((i) => i.refs.includes(`metric:${m.id}`))).toHaveLength(1);
    expect(s.missing.filter((x) => /\(critical\)/.test(x))).toEqual([]);
    expect(s.populated).toBe(true);
  });

  it('is still a gap when the calculation cannot be made', () => {
    const s = noteWithout(['val.peerPeAvg'], ['peerPeAvgComputed']).sections.find((x) => x.id === 'valuation')!;
    expect(s.calculatedFacts.some((i) => i.refs.includes('val.peerPeAvg'))).toBe(false);
    expect(s.missing.filter((x) => /\(critical\)/.test(x))).toHaveLength(1);
    expect(s.populated).toBe(false);
  });
});

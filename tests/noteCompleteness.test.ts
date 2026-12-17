// A complete IC note on any IPO (WP5): what makes a section count as populated, on the Tonbo
// reference case. The tests check the note's structure, not the case's figures.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { terminateOcr, useNodePlatform } from '../src/cli/nodePlatform';
import { buildCaseData } from '../src/cli/buildCase';
import { runCase, type CaseData, type CaseResult } from '../src/engine/pipeline';
import { buildNote } from '../src/engine/note/build';
import { DEMO_USERS, makeEvent } from '../src/engine/review/events';
import { TEMPLATES } from '../src/engine/note/templates';
import type { FieldRecord, MetricRecord, TableValue } from '../src/engine/types';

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
  return buildNote({ data, docs: r.docs, params: r.params, state: r.state, fields, metrics, policy: r.policy, exceptions: r.exceptions, periods: r.resolved.periods, checks: r.checks, redFlags: r.redFlags, summary: r.summary });
}

describe('the analyst recommendation section', () => {
  it('carries the figures of the proposal and what stands before a decision, and leaves the recommendation to the analyst', () => {
    const s = section(r, 'recommendation');
    expect(s.populated).toBe(true);
    // the proposal: amount, shares, bid price, the application category and the indicative policy outcome
    expect(s.calculatedFacts.map((i) => i.refs[0])).toEqual(expect.arrayContaining(['metric:proposedInvestment', 'metric:proposedShares', 'metric:bidPrice']));
    const prop = s.tables.find((x) => x.id === 'proposal-parameters')!;
    expect(prop.rows.map((x) => x.cells[0])).toEqual(['Application category', 'Proposed amount', 'Bid price', 'Appraisal date']);
    expect(prop.rows[0].cells[1]).toBe(r.params.bidCategory);
    expect(prop.rows.every((x) => x.label === 'analyst-input')).toBe(true);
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

  it('is not complete without a proposed amount, and a note without the amount or the recommendation is not submitted', () => {
    const [analyst] = DEMO_USERS;
    const noAmount: CaseData = { ...data, baseParams: { ...data.baseParams, proposedAmountInr: null } };
    const s = section(runCase(noAmount), 'recommendation');
    expect(s.missing).toContain('Proposed investment amount (critical): not set in the case; the note cannot be submitted without it');
    expect(s.populated).toBe(false);
    const submit = (d: CaseData, written: boolean) => {
      const ev = [...d.events];
      if (written) ev.push(makeEvent(ev, 'narrative-edited', analyst, { target: { kind: 'section', id: 'recommendation' }, after: 'Apply.', reason: 'Recommendation' }));
      ev.push(makeEvent(ev, 'note-submitted', analyst, { reason: 'For review' }));
      return runCase(d, ev).state.note.status;
    };
    expect(submit(data, false)).toBe('draft');
    expect(submit(noAmount, true)).toBe('draft');
    expect(submit({ ...data, baseParams: { ...data.baseParams, proposedAmountInr: 0 } }, true)).toBe('draft');
    expect(section(runCase({ ...data, baseParams: { ...data.baseParams, proposedAmountInr: 0 } }), 'recommendation').populated).toBe(false);
    expect(submit(data, true)).toBe('submitted');
  });

  it('is approved only once submitted, and never by the person who submitted it', () => {
    const [analyst] = DEMO_USERS;
    const approver = DEMO_USERS.find((u) => u.role === 'approver')!;
    const status = (steps: [(typeof DEMO_USERS)[number], 'narrative-edited' | 'note-submitted' | 'note-approved'][]) => {
      const ev = [...data.events];
      for (const [who, type] of steps)
        ev.push(makeEvent(ev, type, who, type === 'narrative-edited' ? { target: { kind: 'section', id: 'recommendation' }, after: 'Apply.', reason: 'Recommendation' } : { reason: 'Step' }));
      return runCase(data, ev).state.note.status;
    };
    expect(status([[approver, 'note-approved']])).toBe('draft');
    expect(status([[analyst, 'narrative-edited'], [analyst, 'note-submitted'], [analyst, 'note-approved']])).toBe('submitted');
    expect(status([[analyst, 'narrative-edited'], [analyst, 'note-submitted'], [approver, 'note-approved']])).toBe('approved');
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
    // the engine knows only that it read no value, not that no document prints one
    expect(item.status).toBe('calculated, not read from the documents');
    expect(item.text).toContain(`Formula: ${m.formula}`);
    expect(item.text).toContain('Inputs: ');
    expect(item.citations.length).toBeGreaterThan(0);
    expect(s.calculatedFacts.filter((i) => i.refs.includes(`metric:${m.id}`))).toHaveLength(1);
    expect(s.missing.filter((x) => /\(critical\)/.test(x))).toEqual([]);
    expect(s.populated).toBe(true);
  });

  it('leaves the exception of the missing field as severe as it is: the calculation is not the printed figure', () => {
    const res = runCase({ ...data, candidates: data.candidates.filter((c) => c.fieldKey !== 'val.peerPeAvg') });
    expect(res.metrics['peerPeAvgComputed'].status).toBe('ok');
    expect(section(res, 'valuation').calculatedFacts.some((i) => i.refs.includes('val.peerPeAvg'))).toBe(true);
    const e = res.exceptions.find((x) => x.type === 'missing-field' && x.fieldId === 'val.peerPeAvg')!;
    expect(e.severity).toBe('critical');
  });

  it('is still a gap when the calculation cannot be made', () => {
    const s = noteWithout(['val.peerPeAvg'], ['peerPeAvgComputed']).sections.find((x) => x.id === 'valuation')!;
    expect(s.calculatedFacts.some((i) => i.refs.includes('val.peerPeAvg'))).toBe(false);
    expect(s.missing.filter((x) => /\(critical\)/.test(x))).toHaveLength(1);
    expect(s.populated).toBe(false);
  });
});

describe('a value a person records as not disclosed in the documents', () => {
  const [analyst, reviewer] = DEMO_USERS;
  // the case as if no document printed the rating outlook
  const withoutOutlook = (): CaseData => ({ ...data, candidates: data.candidates.filter((c) => c.fieldKey !== 'rating.outlook') });
  const record = (who: (typeof DEMO_USERS)[number], payload: Record<string, unknown>, base = data.events) => {
    const ev = [...base];
    ev.push(makeEvent(ev, 'field-not-disclosed', who, { target: { kind: 'field', id: 'rating.outlook' }, reason: 'The documents give the grade without an outlook', payload }));
    return ev;
  };
  const exc = (res: CaseResult) => res.exceptions.find((e) => e.type === 'missing-field' && e.fieldId === 'rating.outlook')!;

  it('keeps the field empty and its section open until a person records it', () => {
    const d = withoutOutlook();
    const res = runCase(d);
    expect(res.fields['rating.outlook'].status).toBe('missing');
    expect(section(res, 'rating').populated).toBe(false);
    expect(exc(res).status).toBe('open');
  });

  it('shows the record in the section, which then counts as populated, and leaves the value empty', () => {
    const d = withoutOutlook();
    const res = runCase(d, record(analyst, { pages: 'pages checked in the offer document' }, d.events));
    const f = res.fields['rating.outlook'];
    expect(f.status).toBe('missing');
    expect(f.value).toBeNull();
    expect(f.notDisclosed).toMatchObject({ by: analyst.name, pages: 'pages checked in the offer document', reason: 'The documents give the grade without an outlook' });
    const s = section(res, 'rating');
    expect(s.populated).toBe(true);
    const item = s.verifiedFacts.find((i) => i.refs.includes('rating.outlook'))!;
    expect(item.label).toBe('analyst-input');
    expect(item.status).toBe('not disclosed');
    expect(item.text).toContain('not disclosed in the documents (pages checked: pages checked in the offer document)');
    expect(s.missing.some((x) => x.startsWith('Rating outlook'))).toBe(false);
    // maker-checker: the analyst's record does not close a critical exception; it says a reviewer must
    expect(exc(res).status).toBe('open');
    expect(exc(res).detail).toMatch(/^Recorded as not disclosed in the documents by .*A reviewer accepts this exception/);
  });

  it("closes the critical exception when a reviewer records it, and is undone when withdrawn", () => {
    const d = withoutOutlook();
    const ev = record(reviewer, { pages: 'pages checked in the offer document' }, d.events);
    const res = runCase(d, ev);
    expect(exc(res).status).toBe('accepted');
    expect(exc(res).resolution).toMatchObject({ by: reviewer.name });
    const back = runCase(d, record(reviewer, { withdraw: true }, ev));
    expect(back.fields['rating.outlook'].notDisclosed ?? null).toBeNull();
    expect(section(back, 'rating').populated).toBe(false);
    expect(exc(back).status).toBe('open');
  });

  it('is ignored once the documents give the value', () => {
    const res = runCase(data, record(reviewer, { pages: 'pages checked in the offer document' }));
    expect(res.fields['rating.outlook'].status).not.toBe('missing');
    expect(res.fields['rating.outlook'].notDisclosed ?? null).toBeNull();
    expect(section(res, 'rating').verifiedFacts.some((i) => i.status === 'not disclosed')).toBe(false);
  });

  it('may be recorded by an analyst or a reviewer only', async () => {
    const { can } = await import('../src/engine/review/events');
    expect(['analyst', 'reviewer', 'approver', 'auditor', 'viewer'].filter((r) => can(r as never, 'field-not-disclosed'))).toEqual(['analyst', 'reviewer']);
  });
});

describe("the bank's classification of the issuer", () => {
  it('is a name from the bank\'s book, kept from any model: shown in the policy section, not in the issuer profile', async () => {
    const { AccessIndex } = await import('../src/engine/security/access');
    const { draftAllowed, draftInput } = await import('../src/engine/ai/tasks');
    const idx = new AccessIndex(r);
    expect(idx.field('issuer.industry')).not.toBe('PUBLIC');
    const issuer = section(r, 'issuer');
    const policy = section(r, 'policy');
    expect(issuer.fieldRefs).not.toContain('issuer.industry');
    expect(policy.verifiedFacts.some((i) => i.refs.includes('issuer.industry'))).toBe(true);
    // the issuer profile is still drafted by a model, without the classification
    expect(draftAllowed(issuer, idx)).toBe(true);
    const value = String(r.fields['issuer.industry'].value);
    expect(JSON.stringify(draftInput(issuer))).not.toContain(value);
    // the industry profile names the industry report the offer document draws on instead
    expect(section(r, 'industry').verifiedFacts.some((i) => i.refs.includes('issuer.industryReport'))).toBe(true);
    expect(section(r, 'industry').fieldRefs).not.toContain('issuer.industry');
  });
});

describe('industry profile and strengths', () => {
  it('are sections of both note templates, after the issuer profile', () => {
    for (const t of TEMPLATES) {
      const ids = t.sections.map((x) => x.id);
      expect(ids.slice(ids.indexOf('issuer'), ids.indexOf('issuer') + 3)).toEqual(['issuer', 'industry', 'strengths']);
    }
  });

  it('show the statements as the offer document words them, each row citing its own page', () => {
    for (const [id, field] of [['industry', 'issuer.industryMarket'], ['strengths', 'issuer.strengths']] as const) {
      const s = section(r, id);
      expect(s.populated).toBe(true);
      const t = s.tables.find((x) => x.id === (id === 'industry' ? 'industry-market' : 'strengths'))!;
      const value = r.fields[field].value as { rows: (string | number)[][] };
      expect(t.rows.map((x) => x.cells)).toEqual(value.rows.map((x) => [String(x[0]), String(x[1])]));
      for (const row of t.rows) expect(row.citations![0].page).toBe(Number(row.cells[1]));
      // the table is not repeated as a fact line of the section
      expect(s.verifiedFacts.some((i) => i.refs.includes(field))).toBe(false);
    }
  });

  it('count as not populated, and say what is missing, when nothing is read', () => {
    const n = noteWithout(['issuer.strengths']);
    const s = n.sections.find((x) => x.id === 'strengths')!;
    expect(s.populated).toBe(false);
    expect(s.missing).toEqual(['Strengths (non-critical): not available in the sources']);
  });
});

describe('the summary of outstanding litigation in the key risks', () => {
  it('is shown as the offer document prints it, as a table of the section and not as a fact line', () => {
    const s = section(r, 'risks');
    const f = r.fields['risk.litigationSummary'];
    expect(f.value).not.toBeNull();
    const t = s.tables.find((x) => x.id === 'litigation-summary')!;
    const value = f.value as { columns: string[]; rows: (string | number)[][] };
    expect(t.columns).toEqual(value.columns);
    expect(t.rows.map((x) => x.cells)).toEqual(value.rows.map((x) => x.map(String)));
    expect(t.rows.every((x) => x.citations![0].page === f.primary!.citation.page)).toBe(true);
    expect(s.verifiedFacts.some((i) => i.refs.includes('risk.litigationSummary'))).toBe(false);
  });
});

describe('the summary of contingent liabilities in the key risks', () => {
  it('is shown as the offer document prints it, as a table of the section and not as a fact line', () => {
    const s = section(r, 'risks');
    const f = r.fields['risk.contingentTable'];
    expect(f.value).not.toBeNull();
    const t = s.tables.find((x) => x.id === 'contingent-liabilities')!;
    const value = f.value as { columns: string[]; rows: (string | number)[][] };
    expect(t.rows.map((x) => x.cells)).toEqual(value.rows.map((x) => x.map(String)));
    expect(t.rows.every((x) => x.citations![0].page === f.primary!.citation.page)).toBe(true);
    expect(s.verifiedFacts.some((i) => i.refs.includes('risk.contingentTable'))).toBe(false);
  });
});

describe('tables shown as the offer document prints them', () => {
  const noteWith = (changed: Record<string, FieldRecord>) =>
    buildNote({ data, docs: r.docs, params: r.params, state: r.state, fields: { ...r.fields, ...changed }, metrics: r.metrics, policy: r.policy, exceptions: r.exceptions, periods: r.resolved.periods, checks: r.checks, redFlags: r.redFlags, summary: r.summary });
  const table = (res: ReturnType<typeof noteWith>, id: string) => res.sections.find((s) => s.id === 'risks')!.tables.find((t) => t.id === id)!;

  it('cite each row on the page it is printed on', () => {
    const f = r.fields['risk.litigationSummary'];
    const v = f.value as TableValue;
    const p = f.primary!.citation.page!;
    const last = v.rows.length - 1;
    const t = table(noteWith({ 'risk.litigationSummary': { ...f, value: { ...v, rowPages: v.rows.map((_, i) => (i === last ? p + 1 : p)) } } }), 'litigation-summary');
    expect(t.rows[0].citations![0]).toEqual(f.primary!.citation);
    expect(t.rows[last].citations![0]).toMatchObject({ docId: f.primary!.citation.docId, page: p + 1, excerpt: v.rows[last].map(String).join(' ') });
  });

  it('show a table a person corrected as theirs, cited to them, not as a quote of the document', () => {
    const f = r.fields['risk.contingentTable'];
    const ov = { eventId: 'e-made-up', kind: 'correction' as const, value: f.value, unit: 'TABLE' as const, reason: 'Amounts checked against the page', by: 'A reviewer', at: '2026-10-14T12:00:00+05:30' };
    const t = table(noteWith({ 'risk.contingentTable': { ...f, status: 'reviewer-corrected', override: ov } }), 'contingent-liabilities');
    expect(t.rows.every((x) => x.label === 'analyst-input')).toBe(true);
    expect(t.rows[0].citations!.map((c) => c.docId)).toEqual(['review']);
  });
});

describe('what a person entered, in a section a model may draft', () => {
  it('is never sent to the model: a record of a value not disclosed, a value they corrected', async () => {
    const { AccessIndex } = await import('../src/engine/security/access');
    const { draftAllowed, draftInput } = await import('../src/engine/ai/tasks');
    const [analyst] = DEMO_USERS;
    const d: CaseData = { ...data, candidates: data.candidates.filter((c) => c.fieldKey !== 'issue.anchorBidDate') };
    const ev = [...d.events];
    ev.push(makeEvent(ev, 'field-not-disclosed', analyst, { target: { kind: 'field', id: 'issue.anchorBidDate' }, reason: 'Typed reason: no anchor date in the documents', payload: { pages: 'typed pages 3 to 9' } }));
    ev.push(makeEvent(ev, 'field-corrected', analyst, { target: { kind: 'field', id: 'issue.closeDate' }, before: r.fields['issue.closeDate'].value, after: '2026-10-19', reason: 'Typed correction', payload: { unit: 'DATE' } }));
    const res = runCase(d, ev);
    const s = section(res, 'issue');
    // both are shown in the section
    expect(s.verifiedFacts.filter((i) => i.label === 'analyst-input').map((i) => i.refs[0]).sort()).toEqual(['issue.anchorBidDate', 'issue.closeDate']);
    expect(draftAllowed(s, new AccessIndex(res))).toBe(true);
    const sent = JSON.stringify(draftInput(s));
    expect(sent).not.toContain('typed pages');
    expect(sent).not.toContain('2026-10-19');
    expect(sent).not.toContain('19 Oct 2026');
  });
});

describe('a figure a person corrected, in a section a model may draft', () => {
  it('is shown as theirs in the tables, and neither it nor what is worked out from it is sent to the model', async () => {
    const { AccessIndex } = await import('../src/engine/security/access');
    const { draftAllowed, draftInput } = await import('../src/engine/ai/tasks');
    const [analyst] = DEMO_USERS;
    const id = 'fin.revenue@FY2025';
    const typed = Math.round((r.fields[id].value as number) * 1.0731);
    const ev = [...data.events];
    ev.push(makeEvent(ev, 'field-corrected', analyst, { target: { kind: 'field', id }, before: r.fields[id].value, after: typed, reason: 'Typed correction', payload: { unit: r.fields[id].unit } }));
    const res = runCase(data, ev);
    expect(res.fields[id].status).toBe('reviewer-corrected');
    const before = section(r, 'financials');
    const after = section(res, 'financials');
    expect(draftAllowed(after, new AccessIndex(res))).toBe(true);
    // the rows that show the typed figure are the person's, cited to them first
    const rows = after.tables.flatMap((t) => t.rows).filter((x) => (x.refs ?? []).includes(id));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.label).toBe('analyst-input');
      expect(row.citations![0].docId).toBe('review');
    }
    // nothing sent changes with the typed figure: what showed or was worked out from it is left out
    const sentBefore = draftInput(before);
    const sentAfter = draftInput(after);
    for (const line of sentAfter.facts) expect(sentBefore.facts).toContain(line);
    for (const line of sentAfter.calculations) expect(sentBefore.calculations).toContain(line);
    for (const t of sentAfter.tables) for (const line of t.split('\n')) expect(sentBefore.tables.join('\n').split('\n')).toContain(line);
    // a row worked out from the typed figure (a growth rate, a margin) is left out with the rest
    expect(after.tables.flatMap((t) => t.rows).some((x) => x.fromPerson && !(x.refs ?? []).includes(id))).toBe(true);
    const lines = (d: typeof sentBefore) => d.tables.join('\n').split('\n');
    expect(lines(sentAfter).length).toBeLessThan(lines(sentBefore).length);
    // and the template draft sent with them leaves out its sentences that rest on the typed figure
    expect(after.narrative.some((i) => i.fromPerson)).toBe(true);
    const paras = (d: typeof sentBefore) => d.current.split('\n\n').filter(Boolean);
    for (const p of paras(sentAfter)) expect(paras(sentBefore)).toContain(p);
    expect(paras(sentAfter).length).toBeLessThan(paras(sentBefore).length);
  });

  it('in a table of its own (the peers), accepted from a checked AI reading: cites the page read, then the person, and nothing else', () => {
    const [analyst] = DEMO_USERS;
    const v = r.fields['val.peers'].value;
    const read = { ...r.fields['val.peers'].primary!.citation, page: 413, excerpt: 'made-up passage' };
    const ev = [...data.events];
    ev.push(makeEvent(ev, 'analyst-input', analyst, { target: { kind: 'field', id: 'val.peers' }, after: v, reason: 'Accepted the checked reading', payload: { unit: 'TABLE', ai: { task: 'fill-gaps', model: 'stand-in', readingEventId: null, batch: null, value: v, citation: read } } }));
    const t = section(runCase(data, ev), 'valuation').tables.find((x) => x.id === 'peers')!;
    expect(t.rows.length).toBeGreaterThan(0);
    for (const row of t.rows) {
      expect(row.label).toBe('analyst-input');
      expect(row.citations!.map((c) => [c.docId, c.page])).toEqual([[read.docId, 413], ['review', null]]);
    }
  });

  it('typed into the description of the business is not in the template draft sent to the model', async () => {
    const { draftInput } = await import('../src/engine/ai/tasks');
    const [analyst] = DEMO_USERS;
    const ev = [...data.events];
    ev.push(makeEvent(ev, 'field-corrected', analyst, { target: { kind: 'field', id: 'issuer.business' }, before: r.fields['issuer.business'].value, after: 'We make Zorvantic thermal cameras.', reason: 'Typed correction', payload: { unit: 'TEXT' } }));
    const s = section(runCase(data, ev), 'issuer');
    expect(s.narrative.some((i) => i.text.includes('Zorvantic'))).toBe(true);
    expect(JSON.stringify(draftInput(s))).not.toContain('Zorvantic');
  });
});

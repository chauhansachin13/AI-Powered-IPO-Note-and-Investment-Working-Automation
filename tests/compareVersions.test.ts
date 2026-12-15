/**
 * Two versions of a case compared (WP12), on the reference case: a value corrected, a section
 * approved, the proposed amount changed (which changes the policy outcome), and the comparison as
 * the Audit screen shows it and the audit export writes it. The corrections are made up.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { terminateOcr, useNodePlatform } from '../src/cli/nodePlatform';
import { buildCaseData } from '../src/cli/buildCase';
import { runCase, type CaseData, type CaseResult } from '../src/engine/pipeline';
import { DEMO_USERS, makeEvent } from '../src/engine/review/events';
import { compareVersions, maskComparison } from '../src/engine/review/compare';
import { buildAuditExport } from '../src/engine/output/audit';
import { generateOutputs } from '../src/engine/output';
import type { ReviewEvent, Role, User } from '../src/engine/types';

const person = (role: Role): User => DEMO_USERS.find((u) => u.role === role)!;
const analyst = person('analyst');
const reviewer = person('reviewer');

let data: CaseData;
let events: ReviewEvent[];
let before: CaseResult;
let after: CaseResult;

beforeAll(async () => {
  useNodePlatform();
  data = (await buildCaseData('data/cases/tonbo.case.json', () => {})).data;
  const ev = [...data.events];
  before = runCase(data, [...ev]);
  ev.push(makeEvent(ev, 'field-corrected', reviewer, { target: { kind: 'field', id: 'fin.pat@FY2026' }, before: before.fields['fin.pat@FY2026'].value, after: 123456789, reason: 'Made-up correction for the test', source: 'Test' }));
  ev.push(makeEvent(ev, 'section-approved', reviewer, { target: { kind: 'section', id: 'issuer' }, reason: 'Made-up approval' }));
  ev.push(makeEvent(ev, 'parameter-changed', analyst, { after: { proposedAmountInr: 180000000 }, reason: 'Within the industry limit' }));
  events = ev;
  after = runCase(data, ev);
}, 10 * 60 * 1000);

afterAll(async () => {
  await terminateOcr();
});

describe('comparing two versions of a case', () => {
  it('lists the values that changed, with who changed them and why', () => {
    const c = compareVersions(before, after, events);
    expect([c.from, c.to]).toEqual([before.version, before.version + 3]);
    const pat = c.values.find((v) => v.id === 'fin.pat@FY2026')!;
    expect(pat.kind).toBe('value');
    expect(pat.before).not.toBe(pat.after);
    expect(pat.statusAfter).toBe('reviewer-corrected');
    expect(pat.events).toEqual([expect.objectContaining({ type: 'field-corrected', by: reviewer.name, reason: 'Made-up correction for the test', version: before.version + 1 })]);
    expect(pat.byCaseEvents).toBe(false);
    // a calculation that uses the profit changes with it; no action names it
    const calcs = c.values.filter((v) => v.kind === 'calculation');
    expect(calcs.length).toBeGreaterThan(0);
    expect(calcs.every((v) => v.byCaseEvents && v.events.length === 0)).toBe(true);
    // the parameter change is a case-wide action, named once for all the values it moved
    expect(c.caseEvents).toEqual([expect.objectContaining({ type: 'parameter-changed', by: analyst.name, reason: 'Within the industry limit' })]);
    // nothing else changed
    expect(c.values.some((v) => v.id === 'issue.priceBandHigh')).toBe(false);
  });

  it('lists the sections whose approval changed and the policy outcome in each version', () => {
    const c = compareVersions(before, after, events);
    expect(c.sections).toEqual([expect.objectContaining({ id: 'issuer', before: 'not reviewed', after: 'approved', by: reviewer.name, reason: 'Made-up approval' })]);
    expect(c.policy.before.outcome).toBe(before.policy.summary.indicativeOutcome);
    expect(c.policy.after.outcome).toBe(after.policy.summary.indicativeOutcome);
    expect(c.policy.before.outcome).not.toBe(c.policy.after.outcome);
    expect(c.policy.rules.length).toBeGreaterThan(0);
    for (const r of c.policy.rules) {
      expect(r.before).toBe(before.policy.records.find((x) => x.ruleId === r.ruleId)?.status ?? 'not tested');
      expect(r.after).toBe(after.policy.records.find((x) => x.ruleId === r.ruleId)?.status ?? 'not tested');
    }
    // the same version twice: nothing to list
    const same = compareVersions(after, after, events);
    expect([same.values.length, same.sections.length, same.policy.rules.length, same.caseEvents.length]).toEqual([0, 0, 0, 0]);
    expect(() => compareVersions(after, before, events)).toThrow(/give the earlier version first/);
  });

  it('masks what a role may not see, as the audit export does', () => {
    const c = compareVersions(before, after, events);
    const viewer = maskComparison(c, after, 'viewer');
    expect(viewer.policy.rules).toEqual([]);
    expect(viewer.policy.before.outcome).not.toBe(c.policy.before.outcome);
    expect(viewer.policy.after.outcome).toMatch(/masked: confidential/i);
    // the analyst sees it all
    expect(maskComparison(c, after, 'analyst')).toEqual(c);
  });

  it('writes the comparison into the audit export only when one is given', async () => {
    const c = compareVersions(before, after, events);
    const withIt = await buildAuditExport(after, analyst, '2026-12-15T10:00:00+05:30', c);
    expect(withIt.versionComparison).toEqual(maskComparison(c, after, 'analyst'));
    const without = await buildAuditExport(after, analyst, '2026-12-15T10:00:00+05:30');
    expect('versionComparison' in without).toBe(false);
    const [file] = await generateOutputs(after, analyst, '2026-12-15T10:00:00+05:30', ['audit-json'], { comparison: c });
    expect(file.name).toMatch(new RegExp(`_compare_v${c.from}_v${c.to}\\.json$`));
    expect(JSON.parse(new TextDecoder().decode(file.bytes)).versionComparison.to).toBe(c.to);
  });
});

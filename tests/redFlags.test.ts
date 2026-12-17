// The Red Flag Detector and the IPO summary: what the offer document's sentences say (against labelled
// sentences), what each rule makes of the values, and what the note and the summary then show.

import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runCase, type CaseData, type CaseResult } from '../src/engine/pipeline';
import { signalIn, topCustomersRow } from '../src/engine/extract/signals';
import { readLitigationSummary } from '../src/engine/extract/litigation';
import { detectRedFlags, figure, partyOf, raised, type RedFlagCheck } from '../src/engine/redflags/detect';
import { ipoSummary, objectsIn } from '../src/engine/narrative/ipoSummary';
import type { FieldRecord, TableValue } from '../src/engine/types';
import { DEV_SIGNALS, LOCKED_SIGNALS } from './redFlagBench/cases';

const tonbo = JSON.parse(fs.readFileSync('public/cases/tonbo/case.json', 'utf8')) as CaseData;
const r: CaseResult = runCase(tonbo);

/** the checks of the case with some values changed (null: not read) */
function withValues(values: Record<string, unknown>): Record<string, RedFlagCheck> {
  const any = r.fields['issuer.name'];
  const fields: Record<string, FieldRecord> = { ...r.fields };
  for (const [id, value] of Object.entries(values))
    fields[id] = { ...(fields[id] ?? any), id, value, status: value === null ? 'missing' : 'single-source', primary: value === null ? null : (fields[id]?.primary ?? any.primary) } as FieldRecord;
  return Object.fromEntries(detectRedFlags({ fields, metrics: r.metrics, periods: r.resolved.periods }).map((c) => [c.id, c]));
}
const lit = (columns: string[], rows: (string | number)[][]): TableValue => ({ columns, rows });
const HEAD = ['Party', 'Criminal proceedings', 'Tax proceedings', 'Statutory or regulatory proceedings', 'Disciplinary actions by SEBI or Stock Exchanges against our Promoters', 'Material civil litigations', 'Aggregate amount involved (₹ in million)'];
const L = r.resolved.periods.latestAnnual!;

describe('what a sentence of the offer document says', () => {
  for (const [name, set] of [['practice', DEV_SIGNALS], ['locked', LOCKED_SIGNALS]] as const)
    it(`is read as labelled, in the ${name} set: happened, has not, or only might`, () => {
      expect(set.filter((x) => signalIn(x.kind, x.text) !== x.want).map((x) => `${x.kind}: ${x.text}`)).toEqual([]);
    });
});

describe('the share of the top ten customers', () => {
  it('is read from the row of a table, whichever way it prints the shares', () => {
    const says = (x: string) => `Table: the top 10 customers gave ${x} of revenue from operations, in the order of the columns`;
    expect(topCustomersRow(['Top 10 353.48 98.17 2,822.25 77.83', 'customers'])).toBe(says('98.17%, 77.83%'));
    expect(topCustomersRow(['Top 10 customers 25,332.39 76.11% 19,910.68 58.41%'])).toBe(says('76.11%, 58.41%'));
    expect(topCustomersRow(['Top 10 Customers (%) 97.49 92.82'])).toBe(says('97.49%, 92.82%'));
    expect(topCustomersRow(['Top 10 3,227.02 88.57% 4,426.95 94.88%', 'Suppliers'])).toBeNull();
    expect(topCustomersRow(['Revenue from top 10 1,227.94 5,857.84 3,234.38 2,221.70', 'customers'])).toBeNull();
  });
});

describe('the litigation table', () => {
  it('gives the number of criminal cases by party, with footnote marks left off', () => {
    const c = withValues({ 'risk.litigationSummary': lit(HEAD, [['By our Company', '9', 'NA', 'NA', 'NA', '2', '80.10'], ['Against our Company', '4#', '24', '4', 'N.A.', '-', '3,606.56*'], ['Directors: Against the Directors', '1', 'Nil', 'Nil', 'N.A.', 'Nil', 'Nil']]) }).RF1;
    expect(c.status).toBe('flag');
    expect(c.level).toBe('high');
    expect(c.finding).toBe('5 criminal proceedings are outstanding: 4 against the company and 1 against the directors.');
    expect(c.citations.length).toBeGreaterThan(0);
  });
  it('is never called clear when it was not read, or when its headings run into each other', () => {
    expect(withValues({ 'risk.litigationSummary': null }).RF1.status).toBe('open');
    const mixed = HEAD.map((h, i) => (i === 4 ? 'Material civil Disciplinary litigation' : h));
    expect(withValues({ 'risk.litigationSummary': lit(mixed, [['Against our Promoters', 'Nil', 'Nil', 'Nil', '1', 'Nil', 'Nil']]) }).RF2.status).toBe('open');
  });
  it('does not take a figure against the company for a disciplinary action, which only promoters can have', () => {
    const t = lit(HEAD, [['Against our Company', 'Nil', '3', '2', '52', 'Nil', '10'], ['Against our Promoters', 'Nil', 'Nil', 'Nil', '6', 'Nil', 'Nil']]);
    expect(withValues({ 'risk.litigationSummary': t }).RF2.status).toBe('open');
  });
  it('sets the claims on the issuer against its threshold, and leaves out those on its promoters', () => {
    const t = lit(HEAD, [['Against our Company', 'Nil', '3', 'Nil', 'NA', 'Nil', '40'], ['Against our Promoters', 'Nil', '900', 'Nil', 'Nil', 'Nil', '80,000']]);
    const on = (threshold: number) => withValues({ 'risk.litigationSummary': t, 'risk.materialityThreshold': threshold, [`fin.totalEquity@${L}`]: 1e9 }).RF4;
    expect(on(5e7).status).toBe('clear');
    expect(on(3e7)).toMatchObject({ status: 'flag', level: 'medium' });
    expect(on(3e7).finding).toContain('A further ₹8,000.00 cr is claimed from the promoters, which is not counted here.');
  });
  it('is found by its headings where no sentence announces it, with labels printed around their figures', () => {
    const cell = (text: string, x: number) => ({ text, x0: x, x1: x + text.length * 4, y0: 0, y1: 8 });
    const line = (...cells: [string, number][]) => ({ text: cells.map((c) => c[0]).join(' '), x0: cells[0][1], x1: 560, y0: 0, y1: 8, cells: cells.map(([t, x]) => cell(t, x)) });
    const row = (...v: string[]): [string, number][] => v.map((t, i) => [t, 190 + i * 62]);
    const lines = [
      line(['Brief details of such outstanding litigations are set forth below:', 90]),
      line(['Name of Entity', 97], ...row('Criminal', 'Tax', 'Statutory/', 'Disciplinary', 'Material', 'Aggregate')),
      line(...row('Proceedings', 'proceedings', 'Regulatory', 'actions', 'civil', 'amount')),
      line(['Company', 97]),
      line(['By the Company', 97], ...row('Nil', 'NA', 'NA', 'NA', 'Nil', 'Nil')),
      line(['Against the', 97]),
      line(...row('2', '19', 'Nil', 'NA', '1', '622.40')),
      line(['Company', 97]),
    ];
    const found = readLitigationSummary([{ pageNo: 28, lines, text: lines.map((l) => l.text).join('\n'), section: 'RISK FACTORS' } as never])!;
    expect(found.rows).toEqual([['By the Company', 'Nil', 'NA', 'NA', 'NA', 'Nil', 'Nil'], ['Against the Company', '2', '19', 'Nil', 'NA', '1', '622.40']]);
  });
  it('reads counts and parties as they are printed', () => {
    expect(['1#', '2,559.36', '59.65(1)', '536.65**', 'Nil', '-', 'N.A.', ''].map(figure)).toEqual([1, 2559.36, 59.65, 536.65, null, null, null, null]);
    expect(partyOf('Against our Company')).toBe('the company');
    expect(partyOf('Directors (other than Promoters): Against the Directors')).toBe('the directors');
    expect(partyOf('By our Company')).toBeNull();
  });
});

describe('the rules on figures', () => {
  const ys = r.resolved.periods.annual;
  it('flag a negative cash flow, high in the latest year', () => {
    const all = Object.fromEntries([...ys, ...r.resolved.periods.stub].map((y) => [`fin.cfo@${y}`, 5e7]));
    expect(withValues(all).RF6.status).toBe('clear');
    expect(withValues({ ...all, [`fin.cfo@${ys[0]}`]: -1e7 }).RF6).toMatchObject({ status: 'flag', level: 'medium' });
    expect(withValues({ ...all, [`fin.cfo@${L}`]: -1e7 }).RF6).toMatchObject({ status: 'flag', level: 'high' });
    expect(withValues({ ...all, [`fin.cfo@${L}`]: -1e7, 'issuer.business': 'We are a non-banking finance company' }).RF6.level).toBe('low');
    expect(withValues(Object.fromEntries(Object.keys(all).map((k) => [k, null]))).RF6.status).toBe('open');
  });
  it('flag receivables that outgrow sales only where they are large enough to matter', () => {
    const prev = ys[ys.length - 2];
    const run = (now: number) => withValues({ [`fin.revenue@${L}`]: 1.1e9, [`fin.revenue@${prev}`]: 1e9, [`fin.tradeReceivables@${L}`]: now, [`fin.tradeReceivables@${prev}`]: now / 2 }).RF9;
    expect(run(2e8).status).toBe('flag');
    expect(run(2e7).status).toBe('clear');
  });
  it('flag contingent liabilities and debt by their share of net worth', () => {
    const run = (cl: number, debt: number) => withValues({ [`fin.totalEquity@${L}`]: 1e9, 'risk.contingentLiabilities': cl, [`fin.totalBorrowings@${L}`]: debt });
    expect([run(2e8, 1e9).RF11.status, run(3e8, 1e9).RF11.level, run(6e8, 1e9).RF11.level]).toEqual(['clear', 'medium', 'high']);
    expect([run(0, 1.9e9).RF10.status, run(0, 2.1e9).RF10.status]).toEqual(['clear', 'flag']);
    expect(withValues({ [`fin.totalEquity@${L}`]: -5e6 }).RF10).toMatchObject({ status: 'flag', level: 'high' });
  });
});

describe('on the reference case', () => {
  it('every flag raised names its rule and cites a page, and silence is never called clear', () => {
    const up = raised(r.redFlags);
    expect(up.length).toBeGreaterThan(0);
    for (const c of up) {
      expect(c.rule.length).toBeGreaterThan(20);
      expect(c.citations.length, c.title).toBeGreaterThan(0);
    }
    for (const c of r.redFlags.filter((x) => x.status === 'clear')) expect(c.citations.length, c.title).toBeGreaterThan(0);
    expect(up.map((c) => ['high', 'medium', 'low'].indexOf(c.level!))).toEqual(up.map((c) => ['high', 'medium', 'low'].indexOf(c.level!)).sort());
  });
  it('the note shows the flags first in its risks, with the checks that could not be made', () => {
    const t = r.note.sections.find((s) => s.id === 'risks')!.tables[0];
    expect(t.id).toBe('red-flags');
    expect(t.rows.map((x) => x.cells[0])).toEqual(raised(r.redFlags).map((c) => c.title));
    for (const c of r.redFlags.filter((x) => x.status === 'open')) expect(t.note!.toLowerCase()).toContain(c.title.toLowerCase());
  });
});

describe('the IPO summary', () => {
  it('tells the whole offer, each sentence with its pages, and opens the note', () => {
    const text = r.summary.map((s) => s.text).join('\n');
    expect(text).toContain(String(r.fields['issuer.name'].value));
    expect(text).toMatch(/The company receives none of the money|The money the company raises is for/);
    expect(text).toMatch(/The red flag checks raise \d+ of \d+/);
    expect(text).not.toMatch(/undefined|null|NaN/);
    for (const s of r.summary) expect(s.citations.length, s.text).toBeGreaterThan(0);
    const note = r.note.sections.find((s) => s.id === 'summary')!.narrative.map((n) => n.text);
    expect(note.slice(0, r.summary.length)).toEqual(r.summary.map((s) => s.text));
  });
  it('leaves out what is not known, and says the price band is missing', () => {
    const missing = (id: string) => ({ ...r.fields[id], value: null, status: 'missing', primary: null }) as FieldRecord;
    const fields = { ...r.fields, 'issue.priceBandLow': missing('issue.priceBandLow'), 'issue.priceBandHigh': missing('issue.priceBandHigh'), 'issuer.business': missing('issuer.business') };
    const text = ipoSummary({ fields, metrics: {}, periods: r.resolved.periods, redFlags: [] }).map((s) => s.text).join('\n');
    expect(text).toContain('The price band is not in the documents added so far.');
    expect(text).not.toMatch(/in its own words|times the latest annual earnings|undefined|null|NaN/);
  });
  it('lists the objects without their numbers and sub-items', () => {
    expect(objectsIn('The net proceeds are to be used for: 1. Repayment of certain borrowings; 2. Investment in our subsidiary, for: (a) new stores; and (b) lease payments; and 3. General corporate purposes.')).toEqual(['Repayment of certain borrowings', 'Investment in our subsidiary', 'General corporate purposes']);
    expect(objectsIn('We propose to use the money.')).toEqual([]);
  });
});

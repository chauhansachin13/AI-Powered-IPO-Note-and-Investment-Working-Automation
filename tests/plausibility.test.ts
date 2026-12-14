// Plausibility flags (WP4): a value that rests only on doubtful readings is kept, marked
// low-confidence, never confirmed by a cross-check, and raised as one "implausible value" exception.
// Every page, document and figure below is made up; none is a figure of a case (see leak.test.ts).

import { describe, expect, it } from 'vitest';
import { add, doubt, newContext } from '../src/engine/extract/common';
import { DEFAULT_PARAMS } from '../src/engine/params';
import { runCase, type CaseData } from '../src/engine/pipeline';
import { flagDoubtful } from '../src/engine/resolve/plausibility';
import { EXCEPTION_TYPE_LABELS } from '../src/engine/exceptions/build';
import { exceptionsCsv } from '../src/engine/output/audit';
import { DEMO_USERS } from '../src/engine/review/events';
import { SUMMARY_HEAD, summaryRow } from '../src/cli/holdoutRows';
import { compareHoldout, parseHoldout } from '../scripts/accuracy-gate.mjs';
import type { Candidate, Doubt, FieldRecord, ParsedDocument, ReviewEvent, SourceDocument } from '../src/engine/types';

function documentOf(docId: string, docType: SourceDocument['docType'] = 'PRICE_BAND_AD', rank = 2): SourceDocument {
  return {
    docId, fileName: `${docId}.pdf`, docType, title: docId, versionLabel: '', versionDate: null, sourceOwner: '', confidentiality: 'PUBLIC', checksumSha256: '', sizeBytes: 0,
    mediaType: 'application/pdf', ingestedAt: '2026-10-14T10:00:00+05:30', ingestedBy: 'u', pageCount: 4, ocrPages: [], hierarchyRank: rank,
  };
}

const AD = documentOf('ad');
const RHP = documentOf('rhp', 'RHP', 1);
const PART: Doubt = doubt('part-as-total', 'It was read from the Offer for Sale row, because the advertisement prints a Total Offer Size row whose figures could not be read');
const ZERO: Doubt = doubt('zero-or-placeholder', 'It is 0, but no cited line prints 0, Nil or Not applicable');

let n = 0;
function reading(doc: SourceDocument, fieldKey: string, value: number, doubts?: Doubt[], extra: Partial<Candidate> = {}): Candidate {
  return {
    id: `${doc.docId}/${fieldKey}/${n++}`, fieldKey, period: null, value, unit: 'INR', rawText: String(value),
    citation: { docId: doc.docId, fileName: doc.fileName, docType: doc.docType, page: 3, printedPage: null, section: null, excerpt: `made-up line ${value}`, bbox: null },
    confidence: 0.95, method: 'table', hierarchyRank: doc.hierarchyRank, ...(doubts ? { doubts } : {}), ...extra,
  } as Candidate;
}

function caseOf(candidates: Candidate[], events: ReviewEvent[] = [], docs: SourceDocument[] = [AD, RHP]): CaseData {
  return { caseId: 'made-up', title: 'Made-up case', createdAt: '2026-10-14T10:00:00+05:30', createdBy: 'u', docs, candidates, docNotes: {}, fieldNotes: {}, baseParams: DEFAULT_PARAMS, events };
}

const of = (r: ReturnType<typeof runCase>, type: string, fieldId: string) => r.exceptions.filter((e) => e.type === type && e.fieldId === fieldId);

describe('plausibility flags', () => {
  it('keeps a value whose every reading is doubted, marks it low-confidence and raises one implausible-value exception', () => {
    const r = runCase(caseOf([reading(AD, 'issue.sizeAtCap', 276_480_000, [PART])]));
    const f = r.fields['issue.sizeAtCap'];
    expect(f.value).toBe(276_480_000);
    expect(f.status).toBe('low-confidence');
    expect(f.flags).toEqual([{ rule: 'part-as-total', text: PART.text, candidateIds: [f.primary!.id] }]);
    const ex = of(r, 'implausible-value', 'issue.sizeAtCap');
    expect(ex).toHaveLength(1);
    expect(ex[0].title).toBe('Check this value: Offer size at cap price');
    expect(ex[0].severity).toBe('high');
    expect(ex[0].detail).toContain(PART.text);
    expect(ex[0].detail).toContain('The value is kept and marked low-confidence');
    expect(ex[0].citations.map((c) => c.docId)).toEqual(['ad']);
    // one exception for the field, not a low-confidence one besides
    expect(of(r, 'low-confidence', 'issue.sizeAtCap')).toEqual([]);
  });

  it('flags nothing when an undoubted reading of another source states the same value', () => {
    const r = runCase(caseOf([reading(AD, 'issue.sizeAtCap', 276_480_000, [PART]), reading(RHP, 'issue.sizeAtCap', 276_480_000)]));
    const f = r.fields['issue.sizeAtCap'];
    expect(f.flags ?? []).toEqual([]);
    expect(f.status).not.toBe('low-confidence');
    expect(of(r, 'implausible-value', 'issue.sizeAtCap')).toEqual([]);
  });

  it('passes the doubts of the readings a value is worked out from on to it', () => {
    const doc = documentOf('rhp2', 'RHP', 1);
    const parsed: ParsedDocument = { docId: 'rhp2', pages: [], printedPageIndex: {}, sections: [], warnings: [] };
    const ctx = newContext(doc, parsed);
    const capital = add(ctx, 'fin.shareCapital', 41_000_000, { period: 'FY2026', raw: '41.00', page: null, confidence: 0.9, method: 'table', doubts: [doubt('column-vs-period', 'It was read from a column headed 30.09.2026')] })!;
    const other = add(ctx, 'fin.otherEquity', 318_270_000, { period: 'FY2026', raw: '318.27', page: null, confidence: 0.9, method: 'table' })!;
    const total = add(ctx, 'fin.totalEquity', 359_270_000, { period: 'FY2026', raw: 'share capital + other equity', page: null, confidence: 0.85, method: 'derived-in-source', basedOn: [capital, other] })!;
    expect(other.doubts).toBeUndefined();
    expect(total.doubts).toEqual(capital.doubts);
    const rec = { id: 'fin.totalEquity@FY2026', fieldKey: 'fin.totalEquity', status: 'single-source', primary: total, candidates: [total], setAside: [] } as unknown as FieldRecord;
    flagDoubtful({ [rec.id]: rec });
    expect(rec.status).toBe('low-confidence');
    expect(rec.flags?.[0].rule).toBe('column-vs-period');
  });

  it('never confirms a flagged value, and a check that passes with a flagged figure confirms none of its figures', () => {
    // a fresh issue of 0 that no line prints, an offer for sale and a total: the offer adds up
    const r = runCase(
      caseOf([
        reading(RHP, 'issue.freshIssueShares', 0, [ZERO], { unit: 'SHARES' }),
        reading(RHP, 'issue.ofsShares', 1_280_000, undefined, { unit: 'SHARES' }),
        reading(RHP, 'issue.totalOfferShares', 1_280_000, undefined, { unit: 'SHARES' }),
      ]),
    );
    expect(r.checks.find((c) => c.id === 'offer-split')?.status).toBe('pass');
    expect(r.fields['issue.freshIssueShares'].status).toBe('low-confidence');
    expect(r.fields['issue.ofsShares'].status).toBe('single-source');
    expect(r.fields['issue.totalOfferShares'].status).toBe('single-source');
    expect(of(r, 'implausible-value', 'issue.freshIssueShares')).toHaveLength(1);
  });

  it('does not confirm a price band by checks that a band misread on both sides also passes', () => {
    // a rupee sign read as "3" before both ends of the band: the floor is below the cap and the cap
    // within 120% of the floor, but neither check shows the figures are right
    const r = runCase(caseOf([reading(AD, 'issue.priceBandLow', 3412), reading(AD, 'issue.priceBandHigh', 3433)]));
    expect(r.checks.find((c) => c.id === 'price-band-order')?.status).toBe('pass');
    expect(r.checks.find((c) => c.id === 'price-band-rule')?.status).toBe('pass');
    expect(r.fields['issue.priceBandLow'].status).toBe('single-source');
    expect(r.fields['issue.priceBandHigh'].status).toBe('single-source');
  });

  it('still fails a band whose floor is above its cap, or whose cap is beyond 120% of its floor', () => {
    const order = runCase(caseOf([reading(AD, 'issue.priceBandLow', 3412), reading(AD, 'issue.priceBandHigh', 433)]));
    expect(order.checks.find((c) => c.id === 'price-band-order')?.status).toBe('fail');
    expect(order.fields['issue.priceBandLow'].status).toBe('low-confidence');
    expect(order.fields['issue.priceBandHigh'].status).toBe('low-confidence');
    expect(order.exceptions.map((e) => e.id)).toEqual(expect.arrayContaining(['validation:issue.priceBandLow', 'validation:issue.priceBandHigh', 'check:price-band-order']));
    const rule = runCase(caseOf([reading(AD, 'issue.priceBandLow', 412), reading(AD, 'issue.priceBandHigh', 3433)]));
    expect(rule.checks.find((c) => c.id === 'price-band-rule')?.status).toBe('fail');
    expect(rule.fields['issue.priceBandHigh'].status).toBe('low-confidence');
  });

  it('flags no value a person decided, and adds the doubts of a value in conflict to its explanation', () => {
    const doubted = reading(AD, 'issue.sizeAtCap', 276_480_000, [PART]);
    const confirm: ReviewEvent = {
      id: 'e1', seq: 1, type: 'conflict-resolved', at: '2026-10-15T10:00:00+05:30', actor: { id: 'u-rahul', name: 'Rahul Verma', role: 'reviewer' },
      target: { kind: 'field', id: 'issue.sizeAtCap' }, after: 276_480_000, reason: 'Checked on the page', payload: { candidateId: doubted.id, confirm: true, unit: 'INR' }, version: 2,
    };
    const decided = runCase(caseOf([doubted], [confirm]));
    expect(decided.fields['issue.sizeAtCap'].flags ?? []).toEqual([]);
    expect(of(decided, 'implausible-value', 'issue.sizeAtCap')).toEqual([]);

    const conflict = runCase(caseOf([reading(AD, 'issue.sizeAtCap', 276_480_000, [PART]), reading(RHP, 'issue.sizeAtCap', 2_261_520_000)]));
    const f = conflict.fields['issue.sizeAtCap'];
    expect(f.status).toBe('conflict');
    expect(f.flags ?? []).toEqual([]);
    expect(f.conflict?.explanation).toContain(`Some readings are doubtful: ${PART.text}`);
    expect(of(conflict, 'implausible-value', 'issue.sizeAtCap')).toEqual([]);
    expect(conflict.exceptions.find((e) => e.id === 'conflict:issue.sizeAtCap')?.detail).toContain(PART.text);
  });

  it('names the new exception type in the note and the exports', () => {
    expect(EXCEPTION_TYPE_LABELS['implausible-value']).toBe('Implausible value');
    const r = runCase(caseOf([reading(AD, 'issue.sizeAtCap', 276_480_000, [PART])]));
    // the exception report (the note's table shows the first 40, critical ones first)
    expect(exceptionsCsv(r, DEMO_USERS[1])).toContain('implausible:issue.sizeAtCap,high,Implausible value,Check this value: Offer size at cap price');
    const table = r.note.sections.flatMap((s) => s.tables).find((t) => /^Exceptions:/.test(t.title))!;
    const shown = table.rows.find((row) => row.cells[2] === 'Check this value: Offer size at cap price');
    if (shown) expect(shown.cells[1]).toBe('Implausible value');
    else expect(r.exceptions.filter((e) => e.status === 'open').length).toBeGreaterThan(40);
  });

  it('prints the values flagged by a rule in the holdout summary, and the gate holds the right ones to the floor', () => {
    const row = summaryRow({ name: 'madeup', n: 70, correct: 69, wrong: 0, wrongFlagged: 1, conflict: 0, missing: 0, pdWrong: 0, pdN: 4, flaggedRight: 1, flaggedWrong: 1 });
    const parsed = parseHoldout([...SUMMARY_HEAD, row].join('\n'));
    expect(parsed.madeup).toMatchObject({ gold: 70, correct: 69, wrongReliable: 0, wrongFlagged: 1, flaggedRight: 1, flaggedWrong: 1 });
    const sink = { problems: [] as string[], lowered: [] as string[] };
    compareHoldout(parsed, { madeup: { gold: 70, correct: 69, wrongReliable: 0, flaggedRight: 0 } }, false, sink);
    expect(sink.problems).toEqual(['holdout madeup: 1 right values flagged by a plausibility rule (floor 0)']);
    // a baseline written before the column existed holds the floor at none
    const old = { problems: [] as string[], lowered: [] as string[] };
    compareHoldout(parsed, { madeup: { gold: 70, correct: 69, wrongReliable: 0 } }, false, old);
    expect(old.problems).toHaveLength(1);
    // a results table without the column fails the gate instead of passing it unread
    const none = { problems: [] as string[], lowered: [] as string[] };
    compareHoldout(parseHoldout(row.replace(/ 1 right, 1 wrong \|$/, '')), { madeup: { gold: 70, correct: 69, wrongReliable: 0 } }, false, none);
    expect(none.problems.some((p) => /column is missing/.test(p))).toBe(true);
  });
});

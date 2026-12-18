// Plausibility flags (WP4): a value that rests only on doubtful readings is kept, marked
// low-confidence, never confirmed by a cross-check, and raised as one "implausible value" exception.
// Every page, document and figure below is made up; none is a figure of a case (see leak.test.ts).

import { describe, expect, it } from 'vitest';
import { add, doubt, newContext } from '../src/engine/extract/common';
import { extractRhp } from '../src/engine/extract/rhp';
import { extractPriceBandAd } from '../src/engine/extract/priceBandAd';
import { extractExchangeParameters } from '../src/engine/extract/exchange';
import { DEFAULT_PARAMS } from '../src/engine/params';
import { runCase, type CaseData } from '../src/engine/pipeline';
import { flagDoubtful, zeroWithoutPrint } from '../src/engine/resolve/plausibility';
import { extractStatementRows, readStatementTables } from '../src/engine/extract/statements';
import { parseNumber, scalesNamed } from '../src/engine/util/numbers';
import { markColumnDoubts, readTables, type Table } from '../src/engine/pdf/tables';
import { printedDates } from '../src/engine/util/dates';
import { readSummaryTables } from '../src/engine/extract/summaryTables';
import { fyPeriod, periodFromHeader } from '../src/engine/catalog/periods';
import { runCrossChecks } from '../src/engine/resolve/crossChecks';
import { EXCEPTION_TYPE_LABELS } from '../src/engine/exceptions/build';
import { exceptionsCsv } from '../src/engine/output/audit';
import { DEMO_USERS } from '../src/engine/review/events';
import { SUMMARY_HEAD, summaryRow } from '../src/cli/holdoutRows';
import { compareHoldout, parseHoldout } from '../scripts/accuracy-gate.mjs';
import type { Candidate, Doubt, FieldRecord, Line, ParsedDocument, ParsedPage, ReviewEvent, SourceDocument } from '../src/engine/types';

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

// ---------------------------------------------------------------------------
// Rule (a): a share count of 0, or a figure read from a placeholder
// ---------------------------------------------------------------------------

/** A line of text cells: [x, text] pairs; a cell is five points wide per character. */
function line(y: number, ...cells: [number, string][]): Line {
  const cs = cells.map(([x0, text]) => ({ text, x0, x1: x0 + text.length * 5, y, h: 9 }));
  return { y, x0: cs[0].x0, x1: cs[cs.length - 1].x1, h: 9, text: cs.map((c) => c.text).join(' '), cells: cs };
}

/** A cell centred on x, as the cells of a table column are under their heading. */
const at = (cx: number, text: string): [number, string] => [cx - text.length * 2.5, text];

function coverOf(lines: Line[]) {
  const doc = documentOf('rhp', 'RHP', 1);
  const page: ParsedPage = { pageNo: 1, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section: null };
  const parsed: ParsedDocument = { docId: 'rhp', pages: [page], printedPageIndex: {}, sections: [], warnings: [] };
  const ctx = newContext(doc, parsed);
  extractRhp(ctx);
  return ctx;
}

const freshReadings = (ctx: ReturnType<typeof coverOf>) => ctx.out.filter((c) => c.fieldKey === 'issue.freshIssueShares');
const freshNotes = (ctx: ReturnType<typeof coverOf>) => (ctx.fieldNotes ?? []).filter((x) => x.keys.includes('issue.freshIssueShares')).map((x) => x.text);
const COVER_UNREAD = 'Cover page 1: the offer type is read but the fresh-issue cell does not print Nil or Not applicable, and no fresh-issue count could be read; no count is taken from the cover.';

describe('rule (a): no 0 the page does not print, and no figure from a placeholder', () => {
  it('takes no fresh-issue count of 0 from a cover whose fresh-issue cell prints a placeholder', () => {
    const ctx = coverOf([
      line(704, [40, 'DETAILS OF THE OFFER TO PUBLIC']),
      line(680, [40, 'Type'], at(190, 'Fresh Issue Size'), at(340, 'Offer for Sale Size'), at(490, 'Total Offer Size')),
      line(668, [40, 'Offer for'], at(190, '[●] Equity Shares of'), at(340, 'Up to 1,280,000'), at(490, '[●] Equity Shares')),
      line(656, [40, 'Sale'], at(190, 'face value of ₹10 each'), at(340, 'Equity Shares')),
      line(644, at(190, 'aggregating up to ₹[●]')),
      line(632, at(190, 'million')),
    ]);
    expect(freshReadings(ctx)).toEqual([]);
    expect(freshNotes(ctx)).toContain(COVER_UNREAD);
  });

  it('takes no 0 when the fresh issue is stated in a form no count pattern reads', () => {
    const ctx = coverOf([
      line(704, [40, 'DETAILS OF THE OFFER TO PUBLIC']),
      line(680, [40, 'Fresh Issue: Up to 1,500,000 Equity Shares of face value of ₹10 each']),
      line(668, [40, 'Offer for Sale: Up to 1,280,000 Equity Shares of face value of ₹10 each']),
    ]);
    expect(freshReadings(ctx).map((c) => c.value)).not.toContain(0);
    expect(freshNotes(ctx)).toContain(COVER_UNREAD);
  });

  it('reads 0 from a fresh-issue cell that prints Not applicable, cited on that cell', () => {
    const ctx = coverOf([
      line(704, [40, 'DETAILS OF THE OFFER TO PUBLIC']),
      line(680, [40, 'Type'], at(190, 'Fresh Issue Size'), at(340, 'Offer for Sale Size'), at(490, 'Total Offer Size')),
      line(668, [40, 'Offer for Sale'], at(190, 'Not applicable'), at(340, 'Up to 1,280,000 Equity'), at(490, 'Up to 1,280,000 Equity')),
    ]);
    const [c] = freshReadings(ctx);
    expect(c.value).toBe(0);
    expect(c.rawText).toBe('Not applicable');
    expect(c.citation.excerpt).toBe('Details of the offer to public: fresh issue size - Not applicable');
    expect(c.citation.bbox).toEqual([155, 666, 225, 677]);
    expect(c.doubts).toBeUndefined();
  });

  it('reads the nil under a heading stacked over three lines, wrapped over two', () => {
    const heads = [
      line(704, [40, 'DETAILS OF THE OFFER TO PUBLIC']),
      line(690, [40, 'Type of offer: Offer for Sale']),
      line(680, at(160, 'FRESH'), at(340, 'OFFER FOR'), at(490, 'TOTAL OFFER')),
      line(670, at(160, 'ISSUE'), at(340, 'SALE SIZE'), at(490, 'SIZE')),
      line(660, at(160, 'SIZE')),
    ];
    const nil = coverOf([...heads, line(645, at(160, 'Not'), at(340, 'Up to 1,280,000'), at(490, 'Up to 1,280,000')), line(635, at(160, 'applicable'), at(340, 'Equity Shares'), at(490, 'Equity Shares'))]);
    const [c] = freshReadings(nil);
    expect(c.value).toBe(0);
    expect(c.rawText).toBe('Not applicable');
    // the box covers both lines of the cell
    expect(c.citation.bbox).toEqual([135, 633, 185, 654]);
    // the same heading over a count that no pattern reads: no 0
    const count = coverOf([...heads, line(645, at(160, 'Up to'), at(340, 'Up to 1,280,000')), line(635, at(160, '1,500,000 Equity'), at(340, 'Equity Shares')), line(625, at(160, 'Shares'))]);
    expect(freshReadings(count).map((x) => x.value)).not.toContain(0);
    expect(freshNotes(count)).toContain(COVER_UNREAD);
  });

  it('flags a zero share count that no cited line prints, and a check it adds up with confirms nothing', () => {
    const r = runCase(
      caseOf([
        reading(RHP, 'issue.freshIssueShares', 0, undefined, { unit: 'SHARES', rawText: 'Equity Shares' }),
        reading(RHP, 'issue.ofsShares', 1_280_000, undefined, { unit: 'SHARES', rawText: 'Up to 1,280,000 Equity Shares' }),
        reading(RHP, 'issue.totalOfferShares', 1_280_000, undefined, { unit: 'SHARES', rawText: 'Up to 1,280,000 Equity Shares' }),
      ]),
    );
    const f = r.fields['issue.freshIssueShares'];
    expect(f.status).toBe('low-confidence');
    expect(f.flags?.map((x) => x.rule)).toEqual(['zero-without-print']);
    expect(of(r, 'implausible-value', 'issue.freshIssueShares')).toHaveLength(1);
    expect(r.checks.find((c) => c.id === 'offer-split')?.status).toBe('pass');
    expect(r.fields['issue.totalOfferShares'].status).toBe('single-source');
    expect(r.fields['issue.ofsShares'].status).toBe('single-source');
  });

  it('reads no figure from a placeholder, and keeps the words that say there is none', () => {
    const doc = documentOf('rhp3', 'RHP', 1);
    const ctx = newContext(doc, { docId: 'rhp3', pages: [], printedPageIndex: {}, sections: [], warnings: [] });
    for (const raw of ['₹[●]', '[●] Equity Shares', '[*]', '[]', '[#] million'])
      expect(add(ctx, 'issue.freshIssueShares', 0, { raw, page: null, confidence: 0.9, method: 'table' })).toBeNull();
    expect((ctx.fieldNotes ?? []).filter((x) => /prints a placeholder/.test(x.text))).toHaveLength(5);
    for (const raw of ['-', 'Nil', 'Not applicable', '[●] Equity Shares aggregating up to ₹1,860.00 million'])
      expect(add(ctx, 'issue.ofsShares', 0, { raw, page: null, confidence: 0.9, method: 'table' })?.doubts).toBeUndefined();
  });

  it('does not flag a zero that a line prints in words, and never looks at exposure figures or other documents', () => {
    const SECRET = { ...documentOf('summary', 'RHP', 1), confidentiality: 'CONFIDENTIAL' as const };
    const rec = (fieldKey: string, raw: string, doc: SourceDocument = RHP): FieldRecord => {
      const c = reading(doc, fieldKey, 0, undefined, { unit: 'SHARES', rawText: raw });
      return { id: `${fieldKey}#${n++}`, fieldKey, unit: 'SHARES', value: 0, status: 'single-source', primary: c, candidates: [c], setAside: [] } as unknown as FieldRecord;
    };
    const quiet = ['Nil', '0', '–', '0 (zero) (i.e. 0% of the anchor book)', 'There is no promoter selling shareholder in the Offer', 'The Company does not have an identifiable promoter'].map((raw) => rec('anchor.mfShares', raw));
    const loud = rec('issue.freshIssueShares', 'Equity Shares');
    const exposure = rec('exp.issuerShares', 'Equity Shares');
    const other = rec('issue.freshIssueShares', 'Equity Shares', SECRET);
    const all = [...quiet, loud, exposure, other];
    zeroWithoutPrint(Object.fromEntries(all.map((f) => [f.id, f])), [RHP, SECRET]);
    expect(quiet.map((f) => f.flags ?? [])).toEqual(quiet.map(() => []));
    expect(loud.flags?.[0].rule).toBe('zero-without-print');
    expect(loud.status).toBe('low-confidence');
    expect(exposure.flags).toBeUndefined();
    expect(other.flags).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Rule (b): a part of the offer used as its total
// ---------------------------------------------------------------------------

function documentRead(docType: SourceDocument['docType'], lines: Line[], read: (ctx: ReturnType<typeof newContext>) => void) {
  const doc = documentOf(docType === 'PRICE_BAND_AD' ? 'ad' : 'nse', docType, docType === 'PRICE_BAND_AD' ? 2 : 3);
  const page: ParsedPage = { pageNo: 1, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section: null };
  const ctx = newContext(doc, { docId: doc.docId, pages: [page], printedPageIndex: {}, sections: [], warnings: [] });
  read(ctx);
  return ctx;
}

/** A price band advertisement with an opening sentence and offer table rows (floor ₹206, cap ₹216). */
const advert = (opening: string, ...rows: string[]) =>
  documentRead(
    'PRICE_BAND_AD',
    [
      line(740, [40, opening]),
      line(724, [40, 'PRICE BAND: ₹206 TO ₹216 PER EQUITY SHARE OF FACE VALUE OF ₹10 EACH.']),
      line(712, [40, 'Particulars At Floor Price of ₹206 per Equity Share (₹ in million) At Cap Price of ₹216 per Equity Share (₹ in million)']),
      ...rows.map((r, i) => line(698 - i * 12, [40, r])),
    ],
    extractPriceBandAd,
  );

const OFS_ROW = 'Offer for Sale 1,280,000 263.68 1,280,000 276.48';
const SIZES = ['issue.sizeAtCap', 'issue.sizeAtFloor', 'issue.totalOfferShares'];
const sizes = (ctx: ReturnType<typeof newContext>) => ctx.out.filter((c) => SIZES.includes(c.fieldKey));
const sizeNotes = (ctx: ReturnType<typeof newContext>) => (ctx.fieldNotes ?? []).filter((x) => x.keys.includes('issue.sizeAtCap')).map((x) => x.text);
const OFS_PART = 'Offer table: only the offer for sale row could be read, and the advertisement also names a fresh issue (page 1), so that row is part of the offer, not its size.';

describe('rule (b): a part of the offer is not its total', () => {
  it('does not take the offer for sale row as the offer size when a fresh issue is named by a placeholder count', () => {
    const ctx = advert(
      'INITIAL PUBLIC OFFER OF UP TO [●] EQUITY SHARES COMPRISING A FRESH ISSUE OF UP TO [●] EQUITY SHARES AGGREGATING UP TO ₹1,860.00 MILLION AND AN OFFER FOR SALE OF UP TO 1,280,000 EQUITY SHARES.',
      'Fresh Issue [●] I,86O.OO [●] 1,8 6O.0O',
      OFS_ROW,
      'Total Offer Size [●] 2,I23.68 [●] 2,1 36.4B',
    );
    expect(sizes(ctx)).toEqual([]);
    expect(sizeNotes(ctx)).toContain(OFS_PART);
  });

  it('does not take the offer for sale row as the number of shares offered when a fresh issue is named by a count', () => {
    const ctx = advert('INITIAL PUBLIC OFFER COMPRISING A FRESH ISSUE OF UP TO 2,610,000 EQUITY SHARES AND AN OFFER FOR SALE OF UP TO 1,280,000 EQUITY SHARES.', OFS_ROW);
    expect(sizes(ctx)).toEqual([]);
  });

  it('uses a total row that reads, with no doubt and no note', () => {
    const ctx = advert(
      'INITIAL PUBLIC OFFER COMPRISING A FRESH ISSUE OF UP TO 2,610,000 EQUITY SHARES AND AN OFFER FOR SALE OF UP TO 1,280,000 EQUITY SHARES.',
      'Fresh Issue 2,610,000 537.66 2,610,000 563.76',
      OFS_ROW,
      'Total Offer Size 3,890,000 801.34 3,890,000 840.24',
    );
    expect(ctx.out.find((c) => c.fieldKey === 'issue.sizeAtCap')?.value).toBe(840_240_000);
    expect(ctx.out.find((c) => c.fieldKey === 'issue.totalOfferShares')?.value).toBe(3_890_000);
    expect(sizes(ctx).every((c) => !c.doubts)).toBe(true);
    expect(sizeNotes(ctx)).toEqual([]);
  });

  it.each(['[●]', '[#]', '[*]', '[o]', '[]'])('refuses the part row when the fresh issue is named as "%s" equity shares', (form) => {
    const ctx = advert(`INITIAL PUBLIC OFFER COMPRISING A FRESH ISSUE OF UP TO ${form} EQUITY SHARES AND AN OFFER FOR SALE OF UP TO 1,280,000 EQUITY SHARES.`, OFS_ROW);
    expect(sizes(ctx)).toEqual([]);
    expect(sizeNotes(ctx)).toContain(OFS_PART);
  });

  it('uses the offer for sale row when the advertisement says there is no fresh issue', () => {
    const ctx = advert('INITIAL PUBLIC OFFER BY WAY OF AN OFFER FOR SALE OF UP TO 1,280,000 EQUITY SHARES. There is no fresh issue of [●] equity shares in this Offer.', OFS_ROW);
    expect(ctx.out.find((c) => c.fieldKey === 'issue.sizeAtCap')?.value).toBe(276_480_000);
    expect(ctx.out.find((c) => c.fieldKey === 'issue.totalOfferShares')?.value).toBe(1_280_000);
    expect(sizes(ctx).every((c) => !c.doubts)).toBe(true);
  });

  it('doubts the offer for sale row used as the offer size while a total row is printed whose figures did not read', () => {
    const ctx = advert('INITIAL PUBLIC OFFER BY WAY OF AN OFFER FOR SALE OF UP TO 1,280,000 EQUITY SHARES.', OFS_ROW, 'Total Offer Size 1,28O,OOO 2б3.68 I,280,000 27б.48');
    const read = sizes(ctx);
    expect(read.map((c) => c.fieldKey).sort()).toEqual([...SIZES].sort());
    expect(read.every((c) => c.doubts?.[0]?.rule === 'part-as-total')).toBe(true);
    const r = runCase(caseOf(ctx.out, [], [ctx.doc]));
    expect(r.fields['issue.sizeAtCap'].status).toBe('low-confidence');
    expect(of(r, 'implausible-value', 'issue.sizeAtCap')).toHaveLength(1);
    expect(of(r, 'implausible-value', 'issue.sizeAtCap')[0].detail).toContain('It was read from the Offer for Sale row, because the advertisement prints a Total Offer Size row whose figures could not be read and names no fresh issue');
  });

  const circular = (size: string) => documentRead('EXCHANGE_ISSUE_INFO', [line(700, [40, 'Issue size'], [200, size])], extractExchangeParameters);
  const totals = (ctx: ReturnType<typeof newContext>) => ctx.out.filter((c) => c.fieldKey === 'issue.totalOfferShares');

  it.each([
    'Fresh issue aggregating up to ₹ 1,860.00 million and Offer for Sale of up to 1,280,000 Equity Shares',
    'Fresh issue aggregating up to INR 1,860.00 million and Offer for Sale of up to 1,280,000 Equity Shares',
    'Fresh issue of up to [●] Equity Shares and Offer for Sale of up to 1,280,000 Equity Shares',
    'Fresh issue aggregating up to Rs. 1,860.00 million and Offer for Sale of up to 1,280,000 Equity Shares',
  ])('takes no total from an exchange circular whose fresh issue is an amount or a placeholder: %s', (size) => {
    const ctx = circular(size);
    expect(totals(ctx)).toEqual([]);
    expect((ctx.fieldNotes ?? []).some((x) => x.keys.includes('issue.totalOfferShares'))).toBe(true);
  });

  it('takes the total from an exchange circular that names only an offer for sale', () => {
    const ctx = circular('Offer for Sale of up to 1,280,000 Equity Shares');
    expect(totals(ctx).map((c) => c.value)).toEqual([1_280_000]);
    expect(totals(ctx)[0].doubts).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Rules (c), (d), (e): figures that do not fit the price band
// ---------------------------------------------------------------------------

/** Made-up field records with one reading each, for the checks alone. */
function records(values: Record<string, number>, precision: Record<string, number> = {}): Record<string, FieldRecord> {
  return Object.fromEntries(
    Object.entries(values).map(([id, v]) => {
      const key = id.split('@')[0];
      const c = reading(AD, key, v, undefined, { period: id.split('@')[1] ?? null, precision: precision[id] ?? null });
      return [id, { id, fieldKey: key, label: key, period: c.period, value: v, unit: 'INR', status: 'single-source', validation: { status: 'pass', messages: [] }, confidence: 0.9, primary: c, candidates: [c], setAside: [], notes: [] } as unknown as FieldRecord];
    }),
  );
}
const NO_PERIODS = { annual: [], stub: [], latestAnnual: null } as never;

describe('rule (c): a P/E pair that does not fit the price band', () => {
  const band = (cap: number, floor: number) => [reading(AD, 'issue.priceBandHigh', 168), reading(AD, 'issue.priceBandLow', 160), reading(AD, 'val.peAtCap', cap, undefined, { unit: 'TIMES', precision: 0.01 }), reading(AD, 'val.peAtFloor', floor, undefined, { unit: 'TIMES', precision: 0.01 })];

  it('fails both P/E figures when one has lost a digit, and leaves the price band alone', () => {
    const r = runCase(caseOf(band(9.74, 8.8)));
    const c = r.checks.find((x) => x.id === 'pe-band-ratio')!;
    expect(c.status).toBe('fail');
    expect(c.detail).toBe('Stated 9.74x; expected 8.80 x 168.00 / 160.00 = 9.24x; allowed difference 0.0103x. One of the two P/E figures may be misread (a lost digit)');
    for (const id of ['val.peAtCap', 'val.peAtFloor']) {
      expect(r.fields[id].status).toBe('low-confidence');
      expect(r.fields[id].validation.status).toBe('fail');
      expect(r.exceptions.some((e) => e.id === `validation:${id}`)).toBe(true);
    }
    for (const id of ['issue.priceBandHigh', 'issue.priceBandLow']) {
      expect(r.fields[id].status).toBe('single-source');
      expect(r.fields[id].validation.status).toBe('pass');
      expect(r.exceptions.some((e) => e.id === `validation:${id}`)).toBe(false);
      expect(r.fields[id].notes?.some((n) => /^Cross-check failed: P\/E at cap = P\/E at floor x cap \/ floor .* the check points at /.test(n))).toBe(true);
    }
  });

  it('passes a pair that fits, without confirming it', () => {
    const r = runCase(caseOf(band(19.74, 18.8)));
    expect(r.checks.find((x) => x.id === 'pe-band-ratio')?.status).toBe('pass');
    expect(r.fields['val.peAtCap'].status).toBe('single-source');
    expect(r.fields['val.peAtFloor'].status).toBe('single-source');
  });

  it('still fails a P/E at cap that does not fit the EPS', () => {
    const f = records({ 'val.peAtCap': 3.13, 'issue.priceBandHigh': 168, 'fin.epsDiluted@FY2026': 12.8 }, { 'val.peAtCap': 0.01, 'fin.epsDiluted@FY2026': 0.01 });
    const res = runCrossChecks(f, { annual: ['FY2026'], stub: [], latestAnnual: 'FY2026' } as never);
    expect(res.find((x) => x.id === 'pe-at-cap')?.status).toBe('fail');
  });
});

describe('rule (d): an offer size beyond offer shares x price', () => {
  const offer = (cap: number, floor: number, extra: Candidate[] = []) => [
    reading(AD, 'issue.priceBandHigh', 216),
    reading(AD, 'issue.priceBandLow', 206),
    reading(AD, 'issue.totalOfferShares', 10_470_000, undefined, { unit: 'SHARES' }),
    reading(AD, 'issue.sizeAtCap', cap, undefined, { precision: 10_000 }),
    reading(AD, 'issue.sizeAtFloor', floor, undefined, { precision: 10_000 }),
    ...extra,
  ];

  it('fails a size read from a part of the offer when the employee inputs are not read, and only the size', () => {
    const r = runCase(caseOf(offer(563_760_000, 537_660_000)));
    const cap = r.checks.find((x) => x.id === 'size-bound-at-cap')!;
    expect(cap.status).toBe('fail');
    expect(cap.detail).toBe('Stated ₹563.76 mn; offer shares x cap price = ₹2,261.52 mn (no employee discount was read; one could explain a difference below that figure); allowed difference ₹0.005 mn (rounding of the stated figures)');
    expect(r.checks.find((x) => x.id === 'size-bound-at-floor')?.status).toBe('fail');
    expect(r.checks.find((x) => x.id === 'size-at-cap')?.status).toBe('skipped');
    for (const id of ['issue.sizeAtCap', 'issue.sizeAtFloor']) {
      expect(r.fields[id].status).toBe('low-confidence');
      expect(r.exceptions.some((e) => e.id === `validation:${id}`)).toBe(true);
    }
    for (const id of ['issue.totalOfferShares', 'issue.priceBandHigh', 'issue.priceBandLow']) {
      expect(r.fields[id].validation.status).toBe('pass');
      expect(r.exceptions.some((e) => e.id === `validation:${id}`)).toBe(false);
    }
  });

  it('allows the employee discount on every share where only the discount is read, without confirming the size', () => {
    const discount = reading(AD, 'issue.employeeDiscount', 11);
    const inside = runCase(caseOf(offer(2_250_000_000, 2_146_350_000, [discount])));
    expect(inside.checks.find((x) => x.id === 'size-bound-at-cap')?.status).toBe('pass');
    expect(inside.fields['issue.sizeAtCap'].status).toBe('single-source');
    const outside = runCase(caseOf(offer(563_760_000, 2_146_350_000, [reading(AD, 'issue.employeeDiscount', 11)])));
    const c = outside.checks.find((x) => x.id === 'size-bound-at-cap')!;
    expect(c.status).toBe('fail');
    expect(c.detail).toContain('with the employee discount of ₹11.00 on every share ₹2,146.35 mn');
  });

  it('checks the size exactly, and not by the bound, where the employee inputs are read', () => {
    const f = records({ 'issue.sizeAtCap': 563_760_000, 'issue.totalOfferShares': 10_470_000, 'issue.priceBandHigh': 216, 'issue.employeeReservationShares': 47_500, 'issue.employeeDiscount': 11 }, { 'issue.sizeAtCap': 10_000 });
    const res = runCrossChecks(f, NO_PERIODS);
    expect(res.find((x) => x.id === 'size-at-cap')?.status).toBe('fail');
    expect(res.find((x) => x.id === 'size-bound-at-cap')).toBeUndefined();
  });
});

describe('rule (e): a price band misread by OCR', () => {
  it('repairs a rupee sign read as "3" before the floor, at low confidence with a note', () => {
    const ctx = documentRead('PRICE_BAND_AD', [line(724, [40, 'PRICE BAND: 3412 TO 433 PER EQUITY SHARE OF FACE VALUE OF ₹10 EACH.'])], extractPriceBandAd);
    const floor = ctx.out.find((c) => c.fieldKey === 'issue.priceBandLow')!;
    expect(floor.value).toBe(412);
    expect(floor.confidence).toBeLessThan(0.75);
    expect(floor.notes?.join(' ')).toMatch(/OCR/);
  });
});

// ---------------------------------------------------------------------------
// Rule (f): a scale that differs from the table heading
// ---------------------------------------------------------------------------

describe('rule (f): a scale that differs from the table heading', () => {
  /** An advertisement whose offer table is headed by the given line (floor ₹206, cap ₹216). */
  const headed = (heading: string, rows: string[], after: string[] = []) =>
    documentRead(
      'PRICE_BAND_AD',
      [
        line(740, [40, 'INITIAL PUBLIC OFFER BY WAY OF AN OFFER FOR SALE OF UP TO 1,280,000 EQUITY SHARES.']),
        line(724, [40, 'PRICE BAND: ₹206 TO ₹216 PER EQUITY SHARE OF FACE VALUE OF ₹10 EACH.']),
        line(712, [40, heading]),
        ...rows.map((r, i) => line(698 - i * 12, [40, r])),
        ...after.map((r, i) => line(600 - i * 12, [40, r])),
      ],
      extractPriceBandAd,
    );
  const LAKH_ROWS = ['Offer for Sale 1,280,000 2,636.80 1,280,000 2,764.80', 'Total Offer Size 1,280,000 2,636.80 1,280,000 2,764.80'];

  it('doubts an offer size converted as millions when the table heading says lakhs in words the converter does not take', () => {
    const ctx = headed('Particulars No. of Equity Shares Amount in Lakhs No. of Equity Shares Amount in Lakhs', LAKH_ROWS, ['The market capitalisation of listed peers is stated in million.']);
    const size = ctx.out.find((c) => c.fieldKey === 'issue.sizeAtCap')!;
    expect(size.value).toBe(2_764_800_000);
    expect(size.doubts).toEqual([doubt('scale-vs-heading', 'The amount was converted as ₹ million, but the table heading says lakh')]);
    expect(ctx.out.find((c) => c.fieldKey === 'issue.sizeAtFloor')?.doubts?.[0]?.rule).toBe('scale-vs-heading');
    expect(ctx.out.find((c) => c.fieldKey === 'issue.totalOfferShares')?.doubts).toBeUndefined();
    const r = runCase(caseOf(ctx.out, [], [ctx.doc]));
    expect(r.fields['issue.sizeAtCap'].status).toBe('low-confidence');
    expect(of(r, 'implausible-value', 'issue.sizeAtCap')).toHaveLength(1);
    expect(of(r, 'implausible-value', 'issue.sizeAtCap')[0].detail).toContain('The amount was converted as ₹ million, but the table heading says lakh');
  });

  it.each([
    ['Particulars No. of Equity Shares Amount (₹ in lakh) No. of Equity Shares Amount (₹ in lakh)', LAKH_ROWS, 276_480_000],
    // the rupee sign misread by OCR, or written "Rs.": the scale is still the heading's
    ['Particulars No. of Equity Shares Amount (2 in Lakhs) No. of Equity Shares Amount (2 in Lakhs)', LAKH_ROWS, 276_480_000],
    ['Particulars No. of Equity Shares Amount (Rs. in Lakhs) No. of Equity Shares Amount (Rs. in Lakhs)', LAKH_ROWS, 276_480_000],
    ['Particulars At Floor Price of ₹206 per Equity Share (₹ in million) At Cap Price of ₹216 per Equity Share (₹ in million)', [OFS_ROW, 'Total Offer Size 1,280,000 263.68 1,280,000 276.48'], 276_480_000],
  ])('does not doubt an offer size whose scale is the heading\'s own: %s', (heading, rows, size) => {
    const ctx = headed(heading, rows);
    expect(ctx.out.find((c) => c.fieldKey === 'issue.sizeAtCap')?.value).toBe(size);
    expect(ctx.out.every((c) => !c.doubts)).toBe(true);
  });

  /** A figure cell that ends at the given right edge, as figures in a column do. */
  const fig = (right: number, text: string): [number, string] => [right - text.length * 5, text];
  const sheetPage = (pageNo: number, lines: Line[]): ParsedPage => ({ pageNo, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section: null });
  const heads = (y: number) => [line(y, [318, 'As at March 31,'], [428, 'As at March 31,']), line(y - 12, [99, 'Particulars'], fig(380, '2026'), fig(490, '2025'))];
  const profitPage = sheetPage(40, [
    line(752, [91, 'Restated Statement of Profit and Loss']),
    line(738, [476, '(₹ in million)']),
    ...heads(724),
    line(696, [99, 'Revenue from operations'], fig(390, '3,615.40'), fig(500, '2,947.10')),
    line(684, [99, 'Total income'], fig(390, '3,702.90'), fig(500, '3,011.60')),
    line(672, [99, 'Restated profit for the year'], fig(390, '418.70'), fig(500, '305.20')),
  ]);
  /** A balance sheet with no unit of its own, and below it notes that end in the given line. */
  const sheetWith = (last: string) =>
    sheetPage(41, [
      line(752, [91, 'Restated Statement of Assets and Liabilities']),
      ...heads(738),
      line(710, [99, 'Property, plant and equipment'], fig(390, '1,182.30'), fig(500, '1,046.90')),
      line(698, [99, 'Inventories'], fig(390, '731.60'), fig(500, '642.80')),
      line(686, [99, 'Cash and cash equivalents'], fig(390, '214.70'), fig(500, '188.30')),
      line(674, [99, 'Total assets'], fig(390, '4,861.20'), fig(500, '4,127.50')),
      line(662, [99, 'Total equity'], fig(390, '2,973.40'), fig(500, '2,554.70')),
      line(560, [40, 'Notes: The restated statement above is to be read with the significant accounting policies and the notes to the restated financial']),
      line(548, [40, 'information. The figures have been regrouped and reclassified wherever necessary to conform to the classification adopted for the']),
      line(536, [40, 'latest period presented, as set out in the examination report of the statutory auditors issued for the purpose of the offer.']),
      line(520, [40, last]),
    ]);
  const read = (sheet: ParsedPage) => {
    const ctx = newContext(RHP, { docId: 'rhp', pages: [profitPage, sheet], printedPageIndex: {}, sections: [], warnings: [] });
    extractStatementRows(ctx, readStatementTables([profitPage, sheet], null), 'Restated Financial Statements', 0.95);
    return ctx;
  };

  it('doubts every figure of a statement whose unit is carried from an earlier table while its page names another', () => {
    const sheet = sheetWith('Annexure VI: Statement of other income (₹ in lakh)');
    expect(sheet.text.indexOf('(₹ in lakh)')).toBeGreaterThan(600);
    const ctx = read(sheet);
    const fromSheet = ctx.out.filter((c) => c.citation.page === 41);
    expect(fromSheet.map((c) => c.fieldKey)).toEqual(expect.arrayContaining(['fin.totalAssets', 'fin.totalEquity', 'fin.cash', 'fin.inventories']));
    const assets = fromSheet.find((c) => c.fieldKey === 'fin.totalAssets' && c.period === 'FY2026')!;
    expect(assets.value).toBe(4_861_200_000);
    expect(assets.doubts).toEqual([doubt('scale-vs-heading', 'The amount was converted as ₹ million, the unit of an earlier table, but page 41 says lakh')]);
    expect(fromSheet.every((c) => c.doubts?.[0]?.rule === 'scale-vs-heading')).toBe(true);
    expect(ctx.out.filter((c) => c.citation.page === 40).every((c) => !c.doubts)).toBe(true);
  });

  it.each([
    'Annexure VI: Statement of other income (₹ in million)',
    'Annexure VI: a guarantee of ₹ 1 crore given to the lenders of a subsidiary is not part of these figures.',
  ])('does not doubt a carried unit that the page agrees with or never contradicts: %s', (last) => {
    const ctx = read(sheetWith(last));
    expect(ctx.out.some((c) => c.citation.page === 41 && c.fieldKey === 'fin.totalAssets')).toBe(true);
    expect(ctx.out.every((c) => !c.doubts)).toBe(true);
  });

  it('names the unit of amounts, and not an amount, among the scales a page names', () => {
    expect(scalesNamed('(₹ in lakh) Rs. crores INR million in billions; a fee of ₹ 1 crore')).toEqual(['LAKH', 'CRORE', 'MILLION', 'BILLION']);
    expect(scalesNamed('a guarantee of ₹ 1 crore and Rs. 25 lakhs')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Rule (g): a statement figure whose column heading is not the period it is filed under
// ---------------------------------------------------------------------------

describe('rule (g): a column heading that is not the period the figure is filed under', () => {
  const fig = (right: number, text: string): [number, string] => [right - text.length * 5, text];
  const pageOf = (pageNo: number, lines: Line[]): ParsedPage => ({ pageNo, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section: null });
  /** A balance sheet with a bare "Total" closing each side, under the two given column headings. */
  const balanceSheet = (a: string, b: string) =>
    pageOf(52, [
      line(752, [91, 'Restated Statement of Assets and Liabilities']),
      line(738, [476, '(₹ in million)']),
      line(724, [99, 'Particulars'], fig(390, a), fig(500, b)),
      line(700, [99, 'Equity and liabilities']),
      line(688, [99, 'Equity share capital'], fig(390, '147.50'), fig(500, '147.50')),
      line(676, [99, 'Other equity'], fig(390, '2,825.90'), fig(500, '2,407.20')),
      line(664, [99, 'Total equity'], fig(390, '2,973.40'), fig(500, '2,554.70')),
      line(652, [99, 'Current liabilities']),
      line(640, [99, 'Borrowings'], fig(390, '618.20'), fig(500, '512.40')),
      line(628, [99, 'Trade payables'], fig(390, '904.70'), fig(500, '781.30')),
      line(616, [99, 'Other current liabilities'], fig(390, '364.90'), fig(500, '279.10')),
      line(604, [99, 'Total'], fig(390, '4,861.20'), fig(500, '4,127.50')),
      line(592, [99, 'Non-current assets']),
      line(580, [99, 'Property, plant and equipment'], fig(390, '1,182.30'), fig(500, '1,046.90')),
      line(568, [99, 'Current assets']),
      line(556, [99, 'Inventories'], fig(390, '731.60'), fig(500, '642.80')),
      line(544, [99, 'Trade receivables'], fig(390, '2,732.60'), fig(500, '2,249.50')),
      line(532, [99, 'Cash and cash equivalents'], fig(390, '214.70'), fig(500, '188.30')),
      line(520, [99, 'Total'], fig(390, '4,861.20'), fig(500, '4,127.50')),
    ]);
  const readSheet = (sheet: ParsedPage, tables: Table[]) => {
    const ctx = newContext(RHP, { docId: 'rhp', pages: [sheet], printedPageIndex: {}, sections: [], warnings: [] });
    extractStatementRows(ctx, tables.map((table) => ({ stmt: 'BS' as const, table, page: sheet })), 'Restated Financial Statements', 0.95);
    return ctx;
  };
  const MISFILED = 'It was read from a column headed 30.09.2026, which is not the end of FY2026';

  it('keeps a full-date heading on its own period, with no doubt', () => {
    const [t] = readTables(balanceSheet('30.09.2026', 'March 31, 2026'));
    expect(t.columns.map((c) => c.period?.key)).toEqual(['6M2026-09', 'FY2026']);
    expect(t.columns[0].own).toBe('30.09.2026');
    expect(t.columns[1].own).toMatch(/March 31, 2026$/);
    expect(t.rows.every((r) => r.values.every((v) => !v?.doubts))).toBe(true);
  });

  it('doubts every figure of a six-month column filed under the year, on every path a figure is read by', () => {
    const sheet = balanceSheet('30.09.2026', '31.03.2025');
    const [t] = readTables(sheet);
    // the column filed under the wrong period, as the round D first run did
    t.columns[0].period = fyPeriod(2026);
    markColumnDoubts(t);
    const ctx = readSheet(sheet, [t]);
    const year = ctx.out.filter((c) => c.period === 'FY2026');
    expect(year.map((c) => c.fieldKey)).toEqual(expect.arrayContaining(['fin.inventories', 'fin.totalEquity', 'fin.totalAssets', 'fin.totalEquityAndLiabilities']));
    for (const c of year) expect(c.doubts).toEqual([doubt('column-vs-period', MISFILED)]);
    expect(year.find((c) => c.fieldKey === 'fin.totalAssets')?.notes?.join(' ')).toMatch(/bare "Total" closing the assets/);
    expect(ctx.out.filter((c) => c.period === 'FY2025').every((c) => !c.doubts)).toBe(true);
    const r = runCase(caseOf(ctx.out, [], [RHP]));
    expect(r.fields['fin.totalAssets@FY2026'].status).toBe('low-confidence');
    expect(of(r, 'implausible-value', 'fin.totalAssets@FY2026')[0].detail).toContain(MISFILED);
  });

  it('does not doubt a column headed with the end of the year it is filed under', () => {
    const sheet = balanceSheet('31.03.2026', '31.03.2025');
    const ctx = readSheet(sheet, readTables(sheet));
    expect(ctx.out.find((c) => c.fieldKey === 'fin.totalAssets' && c.period === 'FY2026')?.value).toBe(4_861_200_000);
    expect(ctx.out.every((c) => !c.doubts)).toBe(true);
  });

  it('passes the doubt on through a summary table that takes the column\'s period from the table reader', () => {
    const C = [330, 410, 490];
    const row = (y: number, label: string, ...figures: string[]): Line => line(y, [60, label], ...figures.map((f, i) => fig(C[i], f)));
    const summary = pageOf(9, [
      line(752, [60, 'Summary of Restated Financial Information']),
      line(738, [430, '(in ₹ millions)']),
      line(722, [60, 'Particulars'], [250, 'April 1, 2026 to'], [365, 'March 31,'], [445, 'March 31,']),
      line(710, [240, 'September 30, 2026'], fig(C[1], '2026'), fig(C[2], '2025')),
      row(690, 'Revenue from operations', '2,947.10', '5,206.30', '4,118.90'),
      row(678, 'Restated profit for the year', '305.20', '418.70', '296.40'),
      row(666, 'Total equity', '2,554.70', '2,973.40', '2,431.80'),
      row(654, 'Total assets', '4,127.50', '4,861.20', '3,962.10'),
    ]);
    const [t] = readTables(summary);
    expect(t.columns[0].own).toBe('April 1, 2026 to September 30, 2026');
    const filed = t.columns[0].period!;
    expect(filed.key).not.toBe('6M2026-09');
    const ctx = documentOf('ap', 'ABRIDGED_PROSPECTUS', 3);
    const read = newContext(ctx, { docId: 'ap', pages: [summary], printedPageIndex: {}, sections: [], warnings: [] });
    readSummaryTables(read, [summary], { locator: 'Abridged prospectus: summary of financial information' });
    const first = read.out.filter((c) => c.period === filed.key);
    expect(first.map((c) => c.fieldKey)).toEqual(expect.arrayContaining(['fin.revenue', 'fin.totalAssets']));
    for (const c of first) expect(c.doubts?.[0]?.text).toMatch(/^It was read from a column headed September 30, 2026, which is not the end of /);
    expect(read.out.filter((c) => c.period !== filed.key).every((c) => !c.doubts)).toBe(true);
  });

  /** A made-up table: one row, columns with their own headings and periods. */
  const tableOf = (columns: [string, string][], figures: string[]): Table => {
    const t = {
      page: 1, printedPage: null, caption: '', context: [], scale: 'MILLION', headerText: '', bbox: [0, 0, 0, 0],
      columns: columns.map(([own, key], i) => ({ right: 300 + i * 100, x0: 260 + i * 100, x1: 300 + i * 100, header: own, own, period: fyPeriod(+key.slice(2)) })),
      rows: [{ label: 'Total assets', group: null, values: figures.map((f, i) => ({ text: f, parsed: parseNumber(f), x0: 260 + i * 100, x1: 300 + i * 100, y: 600 })), extra: [], y: 600, yTop: 609, x0: 60, x1: 300 }],
    } as unknown as Table;
    markColumnDoubts(t);
    return t;
  };
  const doubtsOf = (t: Table) => t.rows[0].values.map((v) => v?.doubts?.[0]?.text ?? null);

  it('doubts a column filed under the same year as a column headed with its end, where the figures differ', () => {
    expect(doubtsOf(tableOf([['March 31, 2026', 'FY2026'], ['', 'FY2026']], ['4,861.20', '2,973.40']))).toEqual([
      null,
      'It was read from a column filed under FY2026 whose heading does not print March 31, 2026, while the column headed March 31, 2026 prints another figure (4,861.20)',
    ]);
  });

  it.each<[[string, string][], string[]]>([
    [[['March 31, 2026', 'FY2026'], ['', 'FY2026']], ['4,861.20', '4,861.20']],
    [[['March 31, 2026', 'FY2026'], ['March 31, 2026 and March 31, 2025', 'FY2026']], ['4,861.20', '2,973.40']],
    [[['March 31, 2026 (Restated)', 'FY2026'], ['March 2026 (Audited)', 'FY2026']], ['4,861.20', '2,973.40']],
  ])('does not doubt twin columns with the same figure, or whose headings both print the date: %j', (columns, figures) => {
    expect(doubtsOf(tableOf(columns, figures))).toEqual([null, null]);
  });

  it('reads the dates a column heading prints, on its own, in the order printed', () => {
    const read = (s: string) => printedDates(s).map((d) => [d.year, d.month, d.day]);
    expect(read('As at March 31, 2026')).toEqual([[2026, 3, 31]]);
    expect(read('As at 30th September, 2026')).toEqual([[2026, 9, 30]]);
    expect(read('30.09.2026')).toEqual([[2026, 9, 30]]);
    expect(read('2026-09-30')).toEqual([[2026, 9, 30]]);
    expect(read('30-Sep-2026')).toEqual([[2026, 9, 30]]);
    expect(read('Period ended September 2026')).toEqual([[2026, 9, null]]);
    expect(read('June 30, * 2026')).toEqual([[2026, 6, 30]]);
    expect(read('April 1, 2026 to September 30, 2026')).toEqual([[2026, 4, 1], [2026, 9, 30]]);
    expect(read('Fiscal 2026')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Column headings: the date forms the period reader learns for them
// ---------------------------------------------------------------------------

describe('the period of a column heading printed as a month and year, or a date with dashes', () => {
  const column = (own: string, span = '') => periodFromHeader(own, span, { column: true })?.key ?? null;

  it.each([
    ['September 2026', 'Period ended'],
    ['Sep 2026', 'As at'],
    ['2026-09-30', 'As at'],
    ['30-Sep-2026', 'As at'],
  ])('reads "%s" under "%s" as the six months to September', (own, span) => {
    expect(column(own, span)).toBe('6M2026-09');
  });

  it('reads a range by its end, and keeps every form it read before', () => {
    expect(column('April 2025 to March 2026')).toBe('FY2026');
    expect(column('30.09.2026')).toBe('6M2026-09');
    expect(column('30 Sep 2026', 'As at')).toBe('6M2026-09');
    expect(column('March 31, 2026', 'As at')).toBe('FY2026');
    expect(column('Fiscal 2026')).toBe('FY2026');
    expect(column('2026', 'For the year ended March 31,')).toBe('FY2026');
  });

  it('leaves the date of a heading over several columns, and dates in running text, as they were', () => {
    expect(column('Assumptions for the grant of April 2026', 'For the period ended June 30, 2026')).toBe('3M2026-06');
    expect(periodFromHeader('September 2026', 'Period ended')?.key).toBe('FY2026');
    // a financial year written as a range is named by the year it ends in
    for (const [h, k] of [['2022-23', 'FY2023'], ['FY 2021-22', 'FY2022'], ['2019-2020', 'FY2020'], ['1999-00', 'FY2000']]) expect(periodFromHeader(h)?.key, h).toBe(k);
    expect(periodFromHeader('2022-09-30', '', { column: true })?.key).toBe('6M2022-09');
    // a part of a financial year is never filed as the whole of it, nor under another year
    for (const [h, k] of [['FY2022-23', 'FY2023'], ['H1 2022-23', undefined], ['H1 FY2023', undefined], ['9M FY23', '9M2022-12'], ['9M FY2022-23', '9M2022-12'], ['Q1 FY 2022-23', undefined], ['Nine months 2022-23', '9M2022-12'], ['Half year 2022-23', '6M2022-09'], ['Q3 FY23', undefined], ['H2 2022-23', undefined]] as const) expect(periodFromHeader(h)?.key, h).toBe(k);
    expect(periodFromHeader('Six months ended September 30, 2022')?.key).toBe('6M2022-09');
  });

  it('files each column of a balance sheet headed by month and year under its own period', () => {
    const fig = (right: number, text: string): [number, string] => [right - text.length * 5, text];
    const C = [330, 420, 510];
    const row = (y: number, label: string, ...figures: string[]): Line => line(y, [99, label], ...figures.map((f, i) => fig(C[i], f)));
    const lines = [
      line(752, [91, 'Restated Statement of Assets and Liabilities']),
      line(738, [460, '(₹ in million)']),
      line(724, [99, 'Particulars'], fig(C[0], 'September 2026'), fig(C[1], 'March 2026'), fig(C[2], 'March 2025')),
      row(700, 'Inventories', '806.40', '731.60', '642.80'),
      row(688, 'Total assets', '5,207.90', '4,861.20', '4,127.50'),
      row(676, 'Total equity', '3,164.80', '2,973.40', '2,554.70'),
    ];
    const sheet: ParsedPage = { pageNo: 61, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section: null };
    const ctx = newContext(RHP, { docId: 'rhp', pages: [sheet], printedPageIndex: {}, sections: [], warnings: [] });
    extractStatementRows(ctx, readStatementTables([sheet], null), 'Restated Financial Statements', 0.95);
    const at = (key: string, period: string) => ctx.out.filter((c) => c.fieldKey === key && c.period === period).map((c) => c.value);
    expect(at('fin.totalAssets', 'FY2026')).toEqual([4_861_200_000]);
    expect(at('fin.totalAssets', '6M2026-09')).toEqual([5_207_900_000]);
    expect(at('fin.totalEquity', 'FY2025')).toEqual([2_554_700_000]);
    expect(ctx.out.every((c) => !c.doubts)).toBe(true);
  });
});

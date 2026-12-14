// The blind second reading (work package 4, part 2): a critical value that rests on one source
// family is read again by the language model from the page the engine cited, without being told
// the engine's value, and the two readings are compared strictly. The model is the stand-in
// Messages API. Every page here is made up: the company, the dates and the figures belong to no
// real offer.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { callClaude, type AiCall } from '../src/engine/ai/claude';
import { buildCorpus, buildPagesFile } from '../src/engine/ai/corpus';
import { blind, comparableText, gradeText, planSecond, readAgain, secondConflict, secondEligible, secondFields, secondReadingCompare, secondReadingsEvent, toSecondReading, useSecondReadingEvent, withNeighbours } from '../src/engine/ai/second';
import { CaseCorpus, findValues } from '../src/engine/ai/tasks';
import { FIELD_MAP } from '../src/engine/catalog/fields';
import { DEFAULT_PARAMS } from '../src/engine/params';
import { runCase, type CaseData } from '../src/engine/pipeline';
import { DEMO_USERS, can, makeEvent, replay } from '../src/engine/review/events';
import type { Candidate, FieldRecord, Line, Override, ParsedDocument, ParsedPage, ReviewEvent, SourceDocument } from '../src/engine/types';
import { type MockApi, type MockBlock, type MockRequest, cite, requestDocuments, requestPrompt, startMockApi } from './helpers/mockMessagesApi';

// ---------------------------------------------------------------------------------------------
// A made-up case
// ---------------------------------------------------------------------------------------------

function line(y: number, ...cells: [number, string][]): Line {
  const cs = cells.map(([x0, text]) => ({ text, x0, x1: x0 + text.length * 5, y, h: 9 }));
  return { y, x0: cs[0].x0, x1: cs[cs.length - 1].x1, h: 9, text: cs.map((c) => c.text).join(' '), cells: cs };
}
function page(lines: Line[], pageNo: number, section: string | null = null): ParsedPage {
  return { pageNo, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section };
}
const fig = (right: number, text: string): [number, string] => [right - text.length * 5, text];
const C = [400, 500];
const row = (y: number, label: string, ...figures: string[]): Line => line(y, [60, label], ...figures.map((f, i) => fig(C[i], f)));
const prose = (y: number, text: string) => line(y, [60, text]);

const OFFER = 'THE OFFER';
const SUMMARY = 'SUMMARY OF FINANCIAL INFORMATION';

const RHP_PAGES: ParsedPage[] = [
  page([prose(740, 'RED HERRING PROSPECTUS'), prose(720, 'KESTREL VALVES LIMITED'), prose(700, 'PRICE BAND: ₹ 652 TO ₹ 700 PER EQUITY SHARE OF FACE VALUE OF ₹ 2 EACH')], 1),
  page([prose(750, 'THE OFFER'), prose(730, 'Total offer of up to 96,35,180 Equity Shares'), prose(710, 'Our Company has a long-term rating of CRISIL A-/Stable.')], 2, OFFER),
  page(
    [
      prose(750, 'SUMMARY OF RESTATED STATEMENT OF PROFIT AND LOSS'),
      line(736, [430, '(₹ in million)']),
      line(722, [60, 'Particulars'], fig(C[0], 'Fiscal 2026'), fig(C[1], 'Fiscal 2025')),
      row(706, 'Total income', '4,512.30', '3,918.64'),
      row(694, 'Profit for the year', '318.75', '274.12'),
    ],
    3,
    SUMMARY,
  ),
  page(
    [
      prose(750, 'SUMMARY OF RESTATED STATEMENT OF PROFIT AND LOSS (continued)'),
      line(736, [430, '(₹ in million)']),
      line(722, [60, 'Particulars'], fig(C[0], 'Fiscal 2026'), fig(C[1], 'Fiscal 2025')),
      row(706, 'Revenue from operations', '4,437.91', '3,862.05'),
    ],
    4,
    SUMMARY,
  ),
  page([prose(750, 'RISK FACTORS'), prose(730, 'We depend on a few suppliers of castings.')], 5, 'RISK FACTORS'),
];
const AD_PAGES: ParsedPage[] = [page([prose(750, 'PRICE BAND ADVERTISEMENT'), prose(730, 'Offer of up to 96.35 lakh Equity Shares of Kestrel Valves Limited')], 1)];
const AD_PLAIN: ParsedPage[] = [page([prose(750, 'PRICE BAND ADVERTISEMENT'), prose(730, 'Offer of up to 96.35 Equity Shares in the hundred of Kestrel Valves Limited')], 1)];
const POLICY_PAGES: ParsedPage[] = [page([prose(750, 'INVESTMENT POLICY'), prose(730, 'Minimum issuer rating: A')], 1)];

function sourceDocument(docId: string, docType: SourceDocument['docType'], confidentiality: SourceDocument['confidentiality'], pageCount: number, rank: number, ocrPages: number[] = []): SourceDocument {
  return {
    docId, fileName: `${docId}.pdf`, docType, title: `Kestrel ${docId} draft seven`, versionLabel: 'v7-final', versionDate: '2026-09-30', sourceOwner: '', confidentiality, checksumSha256: '', sizeBytes: 0,
    mediaType: 'application/pdf', ingestedAt: '2026-10-14T10:00:00+05:30', ingestedBy: 'u', pageCount, ocrPages, hierarchyRank: rank,
  };
}
const DOCS = [
  sourceDocument('rhp', 'RHP', 'PUBLIC', RHP_PAGES.length, 1),
  sourceDocument('ad', 'PRICE_BAND_AD', 'PUBLIC', 1, 2),
  sourceDocument('adplain', 'PRICE_BAND_AD', 'PUBLIC', 1, 2),
  sourceDocument('policy', 'INVESTMENT_POLICY', 'CONFIDENTIAL', 1, 9),
];
const parsedOf = (docId: string, pages: ParsedPage[]): ParsedDocument => ({ docId, pages, printedPageIndex: {}, sections: [], warnings: [] });
const PARSED = { rhp: parsedOf('rhp', RHP_PAGES), ad: parsedOf('ad', AD_PAGES), adplain: parsedOf('adplain', AD_PLAIN), policy: parsedOf('policy', POLICY_PAGES) };

let n = 0;
const stated = (fieldKey: string, period: string | null, value: Candidate['value'], unit: Candidate['unit'], pageNo: number, section: string | null, rawText: string, excerpt: string, precision: number | null): Candidate =>
  ({ id: `c${n++}`, fieldKey, period, value, unit, rawText, citation: { docId: 'rhp', fileName: 'rhp.pdf', docType: 'RHP', page: pageNo, section, excerpt }, confidence: 0.95, method: 'table', hierarchyRank: 1, precision }) as Candidate;

const DATA: CaseData = {
  caseId: 'made-up',
  title: 'Made-up case',
  createdAt: '2026-10-14T10:00:00+05:30',
  createdBy: 'u',
  docs: DOCS,
  candidates: [
    stated('issue.priceBandHigh', null, 700, 'INR_PER_SHARE', 1, null, '700', 'PRICE BAND: ₹ 652 TO ₹ 700', 1),
    stated('issue.totalOfferShares', null, 9_635_180, 'SHARES', 2, OFFER, '96,35,180', 'Total offer of up to 96,35,180 Equity Shares', null),
    stated('rating.longTerm', null, 'A-', 'TEXT', 2, OFFER, 'CRISIL A-/Stable', 'long-term rating of CRISIL A-/Stable', null),
    stated('fin.totalIncome', 'FY2026', 4_512_300_000, 'INR', 3, SUMMARY, '4,512.30', 'Total income 4,512.30 3,918.64', 10_000),
    stated('fin.totalIncome', 'FY2025', 3_918_640_000, 'INR', 3, SUMMARY, '3,918.64', 'Total income 4,512.30 3,918.64', 10_000),
    stated('fin.pat', 'FY2026', 318_750_000, 'INR', 3, SUMMARY, '318.75', 'Profit for the year 318.75 274.12', 10_000),
    stated('fin.pat', 'FY2025', 274_120_000, 'INR', 3, SUMMARY, '274.12', 'Profit for the year 318.75 274.12', 10_000),
  ],
  docNotes: {},
  baseParams: DEFAULT_PARAMS,
  events: [],
};

const corpus = new CaseCorpus(buildCorpus(buildPagesFile(DOCS, PARSED), DOCS), DOCS);
const base = runCase(DATA);
const F = (id: string): FieldRecord => base.fields[id];
const like = (f: FieldRecord, o: Partial<FieldRecord>): FieldRecord => ({ ...f, ...o });
/** The field moved to another catalogue key, as if read for it. */
const as = (f: FieldRecord, fieldKey: string, o: Partial<FieldRecord> = {}): FieldRecord => ({ ...f, id: fieldKey, fieldKey, label: FIELD_MAP[fieldKey].label, unit: FIELD_MAP[fieldKey].unit, mandatory: FIELD_MAP[fieldKey].mandatory, confidentiality: FIELD_MAP[fieldKey].confidentiality ?? 'PUBLIC', ...o });
const onDoc = (f: FieldRecord, docId: string): FieldRecord => ({ ...f, primary: { ...f.primary!, citation: { ...f.primary!.citation, docId, fileName: `${docId}.pdf`, page: 1 } } });

// ---------------------------------------------------------------------------------------------
// The stand-in model
// ---------------------------------------------------------------------------------------------

type Scripted = { value: string; quote: RegExp | string; unit?: string } | null;

const askedIn = (req: MockRequest): string[] => {
  const prompt = requestPrompt(req);
  const items = [...prompt.matchAll(/^(\d+)\. (.+)$/gm)].map((m) => m[2]);
  if (items.length) return items;
  const one = /^Find this value in the attached pages: (.+)$/m.exec(prompt);
  return [one ? one[1] : prompt];
};

function reply(req: MockRequest, answerFor: (item: string) => Scripted): { kind: 'reply'; blocks: MockBlock[] } {
  const items = askedIn(req);
  const many = /^Find each of these/.test(requestPrompt(req));
  const blocks: MockBlock[] = [];
  items.forEach((item, i) => {
    const k = many ? `${i + 1}. ` : '';
    const a = answerFor(item);
    const c = a ? cite(req, a.quote) : null;
    if (!a || !c) blocks.push({ text: `${k}value: NOT FOUND\n${k}unit: none\n${k}where: not stated on the attached pages\n` });
    else blocks.push({ text: `${k}value: ` }, { text: a.value, citations: [c] }, { text: `\n${k}unit: ${a.unit ?? '₹ million'}\n${k}where: the row quoted\n` });
  });
  return { kind: 'reply', blocks };
}

/** Reads every value as printed on the pages sent. */
const reader = (item: string): Scripted => {
  if (item.startsWith('Price band - cap')) return { value: '700', quote: '₹ 700', unit: '₹ per share' };
  if (item.startsWith('Total offer size')) return { value: '96,35,180', quote: '96,35,180 Equity Shares', unit: 'equity shares' };
  if (item.startsWith('Long-term credit rating')) return { value: 'CRISIL A-', quote: 'CRISIL A-/Stable', unit: 'none' };
  if (item.startsWith('Total income') && item.includes('2026')) return { value: '4,512.30', quote: 'Total income 4,512.30', unit: '₹ million' };
  if (item.startsWith('Total income')) return { value: '3,918.64', quote: 'Total income 4,512.30 3,918.64', unit: '₹ million' };
  if (item.startsWith('Profit after tax') && item.includes('2026')) return { value: '318.75', quote: 'Profit for the year 318.75', unit: '₹ million' };
  if (item.startsWith('Profit after tax')) return { value: '274.12', quote: 'Profit for the year 318.75 274.12', unit: '₹ million' };
  return null;
};

/** The figures of a text as plain numbers: commas out, trailing decimal zeros out. */
const numbersIn = (s: string): string[] => [...s.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((m) => m[0].replace(/,/g, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, ''));

/** A request with the text of its pages taken out: what the request says besides the pages. */
function withoutPages(req: MockRequest): string {
  const body = req.body;
  return JSON.stringify({
    ...body,
    messages: body.messages.map((m: { content: { type: string; source?: object }[] }) => ({ ...m, content: m.content.map((c) => (c.type === 'document' || c.type === 'image' ? { ...c, source: null } : c)) })),
  });
}

describe('the second reading', () => {
  let api: MockApi;
  let call: AiCall;
  beforeAll(async () => {
    api = await startMockApi();
    call = (req) => callClaude({ baseUrl: api.url, model: 'claude-opus-5-5', apiKey: 'test-key' }, req);
  });
  afterAll(async () => {
    await api.close();
  });

  // -------------------------------------------------------------------------------------------
  describe('which values are read again', () => {
    const cap = F('issue.priceBandHigh');
    it('takes a critical single-source value cited on a public page', () => {
      expect(cap.status).toBe('single-source');
      expect(secondEligible(cap, DOCS)).toBe(true);
      expect(secondEligible(cap, DOCS, 'narrow')).toBe(true);
      expect(secondEligible(like(cap, { status: 'low-confidence' }), DOCS, 'narrow')).toBe(true);
    });
    it('takes a value validated within one party’s documents in the full set only, and one validated by a check in both', () => {
      const internal = like(cap, { status: 'validated', agreement: 'internal' });
      expect(secondEligible(internal, DOCS)).toBe(true);
      expect(secondEligible(internal, DOCS, 'narrow')).toBe(false);
      const byCheck = like(cap, { status: 'validated', agreement: undefined });
      expect(secondEligible(byCheck, DOCS)).toBe(true);
      expect(secondEligible(byCheck, DOCS, 'narrow')).toBe(true);
    });
    it('never takes a value that independent sources state, or one a person set', () => {
      expect(secondEligible(like(cap, { status: 'validated', agreement: 'independent' }), DOCS)).toBe(false);
      const override = { eventId: 'e1', kind: 'correction', value: 700, unit: 'INR_PER_SHARE', reason: 'checked', by: 'u', at: '2026-10-14T10:00:00+05:30' } as Override;
      expect(secondEligible(like(cap, { override }), DOCS)).toBe(false);
      expect(secondEligible(like(cap, { status: 'conflict' }), DOCS)).toBe(false);
      expect(secondEligible(like(cap, { value: null }), DOCS)).toBe(false);
    });
    it('never takes a policy or exposure value, or a value cited on a confidential document', () => {
      const rating = F('rating.longTerm');
      expect(secondEligible(rating, DOCS)).toBe(true);
      expect(secondEligible(onDoc(as(rating, 'pol.minRating'), 'policy'), DOCS)).toBe(false);
      expect(secondEligible(as(rating, 'pol.minRating'), DOCS)).toBe(false);
      expect(secondEligible(as(F('fin.totalIncome@FY2026'), 'exp.netWorth', { period: null }), DOCS)).toBe(false);
      expect(secondEligible(onDoc(rating, 'policy'), DOCS)).toBe(false);
    });
    it('never takes a value no page prints as such, a non-critical value, a table, or a document that is not in the case', () => {
      const rating = F('rating.longTerm');
      expect(FIELD_MAP['issuer.cin'].mandatory).not.toBe('critical');
      expect(secondEligible(as(rating, 'issuer.cin'), DOCS)).toBe(false);
      expect(FIELD_MAP['issue.type'].classified).toBe(true);
      expect(secondEligible(as(rating, 'issue.type'), DOCS)).toBe(false);
      expect(FIELD_MAP['objects.summary'].compare).toBe('none');
      expect(secondEligible(as(rating, 'objects.summary'), DOCS)).toBe(false);
      expect(secondEligible(as(rating, 'risk.topRisks'), DOCS)).toBe(false);
      const income = F('fin.totalIncome@FY2026');
      expect(secondEligible(income, DOCS)).toBe(true);
      expect(secondEligible(like(income, { primary: { ...income.primary!, derivedFrom: ['fin.revenue', 'fin.otherIncome'] } }), DOCS)).toBe(false);
      expect(secondEligible(like(income, { primary: { ...income.primary!, method: 'derived-in-source' } }), DOCS)).toBe(false);
      expect(secondEligible(onDoc(income, 'gone'), DOCS)).toBe(false);
    });
    it('lists the case’s values in the order of its fields', () => {
      expect(secondFields({ fields: base.fields, docs: DOCS }).map((f) => f.id)).toEqual(['rating.longTerm', 'issue.totalOfferShares', 'issue.priceBandHigh', 'fin.totalIncome@FY2026', 'fin.totalIncome@FY2025', 'fin.pat@FY2026', 'fin.pat@FY2025'].filter((id) => Object.keys(base.fields).includes(id)).sort((a, b) => Object.keys(base.fields).indexOf(a) - Object.keys(base.fields).indexOf(b)));
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('what a request says', () => {
    it('is built from the name, period and unit of each value only', () => {
      const f = F('fin.totalIncome@FY2026');
      expect(blind(f)).toEqual({ id: f.id, fieldKey: f.fieldKey, label: f.label, period: f.period, unit: f.unit });
    });
    it('sends neither the engine’s values, their raw text or quote, nor a document’s title, version or date', async () => {
      const at = api.requests.length;
      api.handle((req) => reply(req, reader));
      const run = await readAgain(corpus, { fields: base.fields, docs: DOCS }, call);
      expect(run.readings.filter((r) => r.outcome === 'checked').map((r) => r.fieldId).sort()).toEqual(secondFields({ fields: base.fields, docs: DOCS }).map((f) => f.id).sort());
      const sent = api.requests.slice(at);
      expect(sent.length).toBeGreaterThan(0);
      // the cap of the price band and the total income for Fiscal 2026 are the two figures the prompts once gave as examples
      const values = Object.values(base.fields).flatMap((f) => [f.value, ...f.candidates.map((c) => c.value)]).filter((v): v is number | string => v !== null && typeof v !== 'object');
      expect(values).toContain(700);
      expect(values).toContain(4_512_300_000);
      const forms = new Set(['700', '4512.3', '45123', '451.23', '4512300000', '3918.64', '318.75', '274.12', '9635180', '96.3518']);
      for (const req of sent) {
        const said = withoutPages(req);
        for (const x of numbersIn(said)) expect(forms.has(x), `${x} is sent outside the pages`).toBe(false);
        for (const c of DATA.candidates) {
          expect(said).not.toContain(c.citation.excerpt);
          if (c.unit === 'TEXT') expect(said).not.toContain(c.rawText);
        }
        for (const d of DOCS) {
          expect(said).not.toContain(d.title);
          expect(said).not.toContain(d.versionLabel);
          expect(said).not.toContain(d.versionDate!);
        }
        expect(said).not.toMatch(/September 30|30 September/);
      }
    });
    it('sends no page of a document that is not public', async () => {
      const at = api.requests.length;
      api.handle((req) => reply(req, reader));
      await readAgain(corpus, { fields: { ...base.fields, x: onDoc(F('rating.longTerm'), 'policy') }, docs: DOCS }, call);
      for (const req of api.requests.slice(at)) for (const d of requestDocuments(req)) expect(d.text).not.toContain('INVESTMENT POLICY');
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('the pages', () => {
    it('sends each value’s cited page, one request a page, at most the given number of values each', () => {
      const fields = secondFields({ fields: base.fields, docs: DOCS });
      const plan = planSecond(corpus, fields, { maxFields: 2 });
      expect(plan.noPages).toEqual([]);
      for (const r of plan.requests) {
        expect(r.fields.length).toBeLessThanOrEqual(2);
        expect(r.pages.map((p) => `${p.docId}:${p.page}`)).toEqual([`${r.cited.docId}:${r.cited.page}`]);
        for (const f of r.fields) expect(base.fields[f.id].primary!.citation.page).toBe(r.cited.page);
      }
      // the four statement values of page 3 take two requests
      expect(plan.requests.filter((r) => r.cited.page === 3).map((r) => r.fields.length)).toEqual([2, 2]);
    });
    it('reads a value whose page was read by OCR from the page image, not as text', async () => {
      const docs = DOCS.map((d) => (d.docId === 'rhp' ? { ...d, ocrPages: [3] } : d));
      const c2 = new CaseCorpus(buildCorpus(buildPagesFile(docs, PARSED), docs), docs);
      const plan = planSecond(c2, secondFields({ fields: base.fields, docs }));
      expect(plan.requests.filter((r) => r.cited.page === 3).every((r) => r.mode === 'image' && r.pages.length === 0)).toBe(true);
      const at = api.requests.length;
      api.handle((req) => reply(req, reader));
      const run = await readAgain(c2, { fields: base.fields, docs }, call);
      for (const req of api.requests.slice(at)) expect(requestDocuments(req).map((d) => d.title).join(' ')).not.toMatch(/page 3\b/);
      const img = run.readings.find((r) => r.fieldId === 'fin.totalIncome@FY2026')!;
      expect(img).toMatchObject({ outcome: 'not-asked', attempts: 0 });
      expect(run.cited['fin.totalIncome@FY2026']).toEqual({ docId: 'rhp', page: 3, mode: 'image' });
    });
    it('asks a value not found once more with the page before and after it in the same chapter', async () => {
      expect(withNeighbours(corpus, { docId: 'rhp', page: 3 }).map((p) => p.page)).toEqual([3, 4]);
      expect(withNeighbours(corpus, { docId: 'rhp', page: 4 }).map((p) => p.page)).toEqual([3, 4]);
      const at = api.requests.length;
      let first = true;
      api.handle((req) => {
        const titles = requestDocuments(req).map((d) => d.title).join(' | ');
        if (titles.includes('page 3') && !titles.includes('page 4') && first) {
          first = false;
          return reply(req, () => null);
        }
        return reply(req, reader);
      });
      const income = F('fin.totalIncome@FY2026');
      const run = await readAgain(corpus, { fields: base.fields, docs: DOCS }, call, { fields: [income] });
      const sent = api.requests.slice(at).map((r) => requestDocuments(r).map((d) => d.title));
      expect(sent).toHaveLength(2);
      expect(sent[0]).toEqual([expect.stringMatching(/page 3$/)]);
      expect(sent[1]).toEqual([expect.stringMatching(/page 3$/), expect.stringMatching(/page 4$/)]);
      expect(run.readings[0]).toMatchObject({ fieldId: income.id, outcome: 'checked', attempts: 2, answered: 2 });
      const kept = toSecondReading(corpus, income, run.readings[0], run.cited[income.id])!;
      expect(kept).toMatchObject({ outcome: 'read', mode: 'text', page: { docId: 'rhp', page: 3 }, value: 4_512_300_000, printed: '4,512.30', scale: 1e6, attempts: 2, engineAtReading: { value: 4_512_300_000, candidateId: income.primary!.id } });
      expect(kept.citation).toMatchObject({ docId: 'rhp', page: 3 });
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('the comparison is strict', () => {
    const income = { value: 4_512_300_000, precision: 10_000 };
    it('a figure one low digit off disagrees with the right one, and says so', () => {
      expect(secondReadingCompare(income, { value: 4_512_310_000, printed: '4,512.31', scale: 1e6 }, 'INR')).toEqual({ result: 'disagrees', oneDigitApart: true });
      expect(secondReadingCompare(income, { value: 4_512_300_000, printed: '4,512.30', scale: 1e6 }, 'INR').result).toBe('agrees');
      expect(secondReadingCompare(income, { value: 4_512_300_000, printed: '45,123.00', scale: 1e5 }, 'INR').result).toBe('agrees');
    });
    it('a right figure printed with fewer digits is consistent, not an agreement; a coarser figure that contradicts disagrees', () => {
      expect(secondReadingCompare(income, { value: 4_512_300_000, printed: '4,512.3', scale: 1e6 }, 'INR').result).toBe('fewer-digits');
      expect(secondReadingCompare(income, { value: 4_512_000_000, printed: '4,512', scale: 1e6 }, 'INR').result).toBe('fewer-digits');
      expect(secondReadingCompare(income, { value: 4_513_000_000, printed: '4,513', scale: 1e6 }, 'INR').result).toBe('disagrees');
    });
    it('two amounts within the field’s tolerance for different documents still disagree', () => {
      const tol = FIELD_MAP['issue.sizeAtCap'].tolerance!;
      expect(tol).toBeGreaterThan(0);
      const size = { value: 6_744_626_000, precision: 1e5 };
      const near = Math.round(size.value * (1 - tol / 2) / 1e5) * 1e5;
      expect(secondReadingCompare(size, { value: near, printed: (near / 1e7).toFixed(2), scale: 1e7 }, 'INR').result).toBe('disagrees');
    });
    it('a share count and a date must be the same', () => {
      expect(secondReadingCompare({ value: 9_635_180, precision: null }, { value: 9_635_180, printed: '96,35,180' }, 'SHARES').result).toBe('agrees');
      expect(secondReadingCompare({ value: 9_635_180, precision: null }, { value: 9_635_181, printed: '96,35,181' }, 'SHARES')).toEqual({ result: 'disagrees', oneDigitApart: true });
      expect(secondReadingCompare({ value: '2026-11-03' }, { value: '2026-11-04' }, 'DATE').result).toBe('disagrees');
      expect(secondReadingCompare({ value: '2026-11-03' }, { value: '2026-11-03' }, 'DATE').result).toBe('agrees');
    });
    it('a grade keeps its sign, whatever the agency’s name and brackets around it', () => {
      expect(gradeText('[ICRA]A- (Stable)')).toBe('A- STABLE');
      const rating = (a: string, b: string) => secondReadingCompare({ value: a }, { value: b }, 'TEXT', 'rating.longTerm').result;
      expect(rating('A-', 'A')).toBe('disagrees');
      expect(rating('A', 'A+')).toBe('disagrees');
      expect(rating('A-', 'CRISIL A-')).toBe('agrees');
      expect(rating('A-', '[ICRA]A-')).toBe('agrees');
      expect(rating('A-', 'CRISIL A-/Stable')).toBe('agrees');
      expect(rating('BBB+', 'IND BBB+/Stable')).toBe('agrees');
      expect(rating('A', 'a rating of A (Stable) from CARE')).toBe('agrees');
      expect(rating('A+', 'Crisil Ratings Crisil A+/Stable')).toBe('agrees');
      expect(comparableText('rating.longTerm', 'CRISIL AA-/Stable; CRISIL A1+')).toBe('AA-');
      const outlook = (a: string, b: string) => secondReadingCompare({ value: a }, { value: b }, 'TEXT', 'rating.outlook').result;
      expect(outlook('Stable', 'CRISIL A-/Stable')).toBe('agrees');
      expect(outlook('Stable', 'Positive')).toBe('disagrees');
    });
    it('a name agrees whatever its spacing, dots and abbreviations, and differs by a letter', () => {
      const name = (a: string, b: string) => secondReadingCompare({ value: a }, { value: b }, 'TEXT', 'issue.marketMaker').result;
      expect(name('R. K. Stockbroking (P) Limited', 'R.K. STOCKBROKING PRIVATE LIMITED')).toBe('agrees');
      expect(name('Kestrel Valves Limited', 'KESTREL VALVES LTD.')).toBe('agrees');
      expect(name('Kestrel Valves Limited', 'Kestrel Valve Limited')).toBe('disagrees');
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('a count printed in lakhs', () => {
    const shares = as(F('issue.totalOfferShares'), 'issue.totalOfferShares', { value: null, status: 'missing' });
    const ask = (docId: string) => {
      api.handle((req) => reply(req, () => ({ value: '96.35', quote: /96\.35[^\n]*/, unit: 'lakh Equity Shares' })));
      return findValues(corpus, [corpus.page(docId, 1)!], [{ docId, page: 1, score: 0 }], [shares], call);
    };
    it('is read in shares when the page prints the scale', async () => {
      const [r] = await ask('ad');
      expect(r).toMatchObject({ value: 9_635_000, printed: '96.35', scale: 1e5, verified: true });
      expect(r.checks.map((c) => c.text)).toContain('Scale: lakh, stated on the page');
    });
    it('fails the check when the page does not print the scale', async () => {
      const [r] = await ask('adplain');
      expect(r.verified).toBe(false);
      expect(r.checks.find((c) => !c.ok)?.text).toBe('The answer gives the count in lakh, but the page does not mention it');
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('how the pipeline applies a reading', () => {
    const ANALYST = DEMO_USERS.find((u) => u.role === 'analyst')!;
    const REVIEWER = DEMO_USERS.find((u) => u.role === 'reviewer')!;
    const APPROVER = DEMO_USERS.find((u) => u.role === 'approver')!;
    const AT = '2026-10-15T09:00:00+05:30';
    /** The case with some readings changed: the engine misreads a figure, or reads it with low confidence. */
    const variant = (change: (c: Candidate) => Candidate): CaseData => ({ ...DATA, candidates: DATA.candidates.map((c) => change({ ...c, citation: { ...c.citation } })) });
    // the engine misreads the cap as 710 (the page prints 700), and reads the rating with low confidence
    const MISREAD = variant((c) => (c.fieldKey === 'issue.priceBandHigh' ? { ...c, value: 710, rawText: '710' } : c.fieldKey === 'rating.longTerm' ? { ...c, confidence: 0.5 } : c));

    /** Read the case's values again with a reader, and record the run as an analyst. */
    async function recorded(data: CaseData, answer: (item: string) => Scripted = reader, before: ReviewEvent[] = []): Promise<ReviewEvent[]> {
      api.handle((req) => reply(req, answer));
      const r = runCase(data, before);
      const run = await readAgain(corpus, { fields: r.fields, docs: r.docs }, call);
      const ev = secondReadingsEvent(corpus, r, run, data.caseId, { reader: 'stand-in' });
      return [...before, makeEvent(before, ev.type, ANALYST, { ...ev.fields, at: AT })];
    }

    it('confirms a single-source value the reading agrees with, keeping the engine’s citation', async () => {
      const events = await recorded(DATA);
      const r = runCase(DATA, events);
      const cap = r.fields['issue.priceBandHigh'];
      expect(base.fields['issue.priceBandHigh'].status).toBe('single-source');
      expect(cap).toMatchObject({ status: 'validated', agreement: 'second-reading', value: 700 });
      expect(cap.primary!.citation).toEqual(base.fields['issue.priceBandHigh'].primary!.citation);
      expect(cap.secondReading).toMatchObject({ result: 'agrees', effect: 'confirmed' });
      expect(cap.notes).toContain('A second reading by claude-opus-5-5 on 2026-10-15 (rhp.pdf p.1) agrees: 700');
      expect(r.exceptions.filter((e) => e.fieldId === cap.id)).toEqual([]);
      expect(r.state.secondReadings[cap.id]).toMatchObject({ eventId: events[0].id, at: AT, outcome: 'read', engineAtReading: { value: 700 } });
    });

    it('leaves a low-confidence value low-confidence, and says in its exception that the reading agrees', async () => {
      const events = await recorded(MISREAD);
      const without = runCase(MISREAD);
      const r = runCase(MISREAD, events);
      const rating = r.fields['rating.longTerm'];
      expect(without.fields['rating.longTerm'].status).toBe('low-confidence');
      expect(rating).toMatchObject({ status: 'low-confidence', secondReading: { result: 'agrees', effect: 'noted' } });
      const ex = r.exceptions.find((e) => e.id === 'low-confidence:rating.longTerm')!;
      expect(ex.status).toBe('open');
      expect(ex.detail).toContain('A second reading of the same page agrees (by claude-opus-5-5 on 2026-10-15 (rhp.pdf p.2))');
      // the rating is a policy input: its rule comes out as it did without the reading
      const outcome = (x: typeof r) => x.policy.records.map((c) => [c.ruleId, c.status]);
      expect(outcome(r)).toEqual(outcome(without));
    });

    it('makes a disagreement a conflict with the engine’s value proposed, citing only the engine’s reading', async () => {
      const events = await recorded(MISREAD);
      const r = runCase(MISREAD, events);
      const cap = r.fields['issue.priceBandHigh'];
      expect(cap).toMatchObject({ status: 'conflict', value: 710, secondReading: { result: 'disagrees', effect: 'conflict', oneDigitApart: true } });
      expect(cap.conflict!.proposedCandidateId).toBe(cap.primary!.id);
      expect(cap.conflict!.values).toEqual([
        { value: 710, candidateIds: [cap.primary!.id], sources: ['rhp.pdf p.1'] },
        { value: 700, candidateIds: [], sources: ['rhp.pdf p.1 (AI reading, not accepted)'] },
      ]);
      const ex = r.exceptions.find((e) => e.id === 'conflict:issue.priceBandHigh')!;
      expect(ex).toMatchObject({ status: 'open', title: 'Sources disagree: Price band - cap' });
      expect(ex.detail).toContain('quoting "₹ 700"');
      expect(ex.detail).toContain('one digit apart');
      expect(ex.citations).toEqual([cap.primary!.citation]);
      const items = r.note.sections.flatMap((x) => [...x.verifiedFacts, ...x.calculatedFacts, ...x.narrative]);
      const fact = items.find((i) => i.refs?.includes('issue.priceBandHigh'));
      expect(fact?.text).toMatch(/710.*\[proposed, not confirmed\]/);
      // the note cites no page for the reading nobody accepted
      const cited = [...items.flatMap((i) => i.citations ?? []), ...r.note.sections.flatMap((x) => [...x.sources, ...x.tables.flatMap((t) => t.rows.flatMap((w) => w.citations ?? []))])];
      expect(cited.length).toBeGreaterThan(0);
      for (const c of cited) expect(c.excerpt).not.toBe('₹ 700');
    });

    it('changes nothing for a reading that found no value or failed a check, and keeps it on record', async () => {
      const answer = (item: string): Scripted =>
        item.startsWith('Price band - cap') ? null : item.startsWith('Total income') && item.includes('2026') ? { value: '4,512.39', quote: 'Total income 4,512.30', unit: '₹ million' } : reader(item);
      const events = await recorded(DATA, answer);
      const r = runCase(DATA, events);
      expect(r.state.secondReadings['issue.priceBandHigh'].outcome).toBe('not-found');
      expect(r.state.secondReadings['fin.totalIncome@FY2026'].outcome).toBe('failed-check');
      for (const id of ['issue.priceBandHigh', 'fin.totalIncome@FY2026']) {
        expect(r.fields[id].status).toBe(base.fields[id].status);
        expect(r.fields[id].secondReading).toMatchObject({ result: null, effect: 'none' });
        expect(r.fields[id].notes ?? []).toEqual(base.fields[id].notes ?? []);
      }
    });

    it('lets a person keep the engine’s value, use the AI value with its page, or enter another value', async () => {
      const events = await recorded(MISREAD);
      const r = runCase(MISREAD, events);
      const cap = r.fields['issue.priceBandHigh'];
      expect(secondConflict(cap)).toBe(true);
      // keep the engine's value
      const keep = [...events, makeEvent(events, 'conflict-resolved', REVIEWER, { target: { kind: 'field', id: cap.id }, before: 710, after: 710, reason: 'The page prints 710 on the cover', payload: { candidateId: cap.primary!.id, unit: cap.unit } })];
      expect(runCase(MISREAD, keep).fields[cap.id]).toMatchObject({ status: 'reviewer-resolved', value: 710 });
      // use the AI value: cited on the AI's page and quote
      const use = useSecondReadingEvent(cap, 'The page prints 700', (c) => `${c.fileName} p.${c.page}`)!;
      expect(use.fields.payload).toMatchObject({ ai: { task: 'second-reading', value: 700, readingEventId: events[0].id } });
      const used = [...events, makeEvent(events, use.type, ANALYST, use.fields)];
      const after = runCase(MISREAD, used).fields[cap.id];
      expect(after).toMatchObject({ status: 'analyst-input', value: 700 });
      expect(after.override!.ai).toMatchObject({ task: 'second-reading', readingEventId: events[0].id });
      expect(after.override!.citation).toMatchObject({ docId: 'rhp', page: 1, excerpt: '₹ 700' });
      // a value changed before it was recorded is the person's own: no AI page is cited
      const changed = [...events, makeEvent(events, use.type, ANALYST, { ...use.fields, after: 705 })];
      expect(runCase(MISREAD, changed).fields[cap.id].override!.citation).toBeUndefined();
      // reopened by a reviewer: the reading is turned down and never applied again
      const reopened = [...used, makeEvent(used, 'exception-reopened', REVIEWER, { target: { kind: 'exception', id: 'conflict:issue.priceBandHigh' }, reason: 'The cover prints 710', payload: { fieldId: cap.id } })];
      const back = runCase(MISREAD, reopened);
      expect(back.state.secondReadings[cap.id]).toBeUndefined();
      expect(back.state.declinedSecondReadings[cap.id]).toHaveLength(1);
      expect(back.fields[cap.id]).toMatchObject({ status: 'single-source', value: 710 });
      const again = await recorded(MISREAD, reader, reopened);
      expect(runCase(MISREAD, again).fields[cap.id]).toMatchObject({ status: 'single-source', value: 710 });
    });

    it('compares again with the value of each run, and ignores a reading of a document no longer in use', async () => {
      const events = await recorded(MISREAD);
      expect(runCase(MISREAD, events).fields['issue.priceBandHigh'].status).toBe('conflict');
      // the engine now reads the cap right: the same recorded reading agrees
      expect(runCase(DATA, events).fields['issue.priceBandHigh']).toMatchObject({ status: 'validated', agreement: 'second-reading' });
      // a reading of another public document, then that document taken out of the case
      const moved = events.map((e) => ({ ...e, payload: { ...e.payload, readings: (e.payload!.readings as { fieldId: string; page: object }[]).map((x) => (x.fieldId === 'issue.priceBandHigh' ? { ...x, page: { docId: 'ad', page: 1 } } : x)) } }));
      expect(runCase(MISREAD, moved).fields['issue.priceBandHigh'].status).toBe('conflict');
      const removed = [...moved, makeEvent(moved, 'document-removed', ANALYST, { target: { kind: 'document', id: 'ad' }, reason: 'Not this offer' })];
      const r = runCase(MISREAD, removed);
      expect(r.fields['issue.priceBandHigh']).toMatchObject({ status: 'single-source', value: 710 });
      expect(r.fields['issue.priceBandHigh'].secondReading).toBeUndefined();
    });

    it('is recorded by an analyst or a reviewer, moves the version and sends an approved note back to draft', async () => {
      expect(can('analyst', 'second-readings-recorded')).toBe(true);
      expect(can('reviewer', 'second-readings-recorded')).toBe(true);
      expect(can('approver', 'second-readings-recorded')).toBe(false);
      const approved = [makeEvent([], 'note-approved', APPROVER, { target: { kind: 'case', id: DATA.caseId }, reason: 'Approved', at: AT })];
      const events = await recorded(DATA, reader, approved);
      expect(events[1].version).toBe(events[0].version + 1);
      const s = replay(DATA.baseParams, events);
      expect(s.note.status).toBe('draft');
      expect(s.note.comment).toMatch(/^Changed after approval \(second readings recorded/);
      expect(s.changes.fields['issue.priceBandHigh']).toBe(events[1].version);
      expect(Object.keys(s.secondReadings).sort()).toEqual(secondFields({ fields: base.fields, docs: DOCS }).map((f) => f.id).sort());
    });
  });
});

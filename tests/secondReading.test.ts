// The blind second reading (work package 4, part 2): a critical value that rests on one source
// family is read again by the language model from the page the engine cited, without being told
// the engine's value, and the two readings are compared strictly. The model is the stand-in
// Messages API. Every page here is made up: the company, the dates and the figures belong to no
// real offer.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { callClaude, type AiCall } from '../src/engine/ai/claude';
import { buildCorpus, buildPagesFile } from '../src/engine/ai/corpus';
import { type PageTile, blind, checkImageAnswer, comparableText, fitsImageLimit, gradeText, imageScale, imageTokens, pageImageScale, planSecond, readAgain, secondConflict, secondEligible, secondFields, secondReadingCompare, secondReadingsEvent, tileBoxes, toSecondReading, useSecondReadingEvent, withNeighbours } from '../src/engine/ai/second';
import { runCrossChecks } from '../src/engine/resolve/crossChecks';
import { valuesAgree } from '../src/engine/resolve/reconcile';
import type { BuiltCase } from '../src/cli/buildCase';
import type { AiOptions, GoldField, Outcome } from '../src/cli/holdoutAi';
import { planSecondAi, scoreSecond, secondSummary } from '../src/cli/holdoutSecond';
import { CaseCorpus, findValues } from '../src/engine/ai/tasks';
import { FIELD_MAP } from '../src/engine/catalog/fields';
import { DEFAULT_PARAMS } from '../src/engine/params';
import { runCase, type CaseData } from '../src/engine/pipeline';
import { DEMO_USERS, can, makeEvent, replay } from '../src/engine/review/events';
import type { Candidate, FieldRecord, Line, Override, ParsedDocument, ParsedPage, ReviewEvent, SourceDocument } from '../src/engine/types';
import { type MockApi, type MockBlock, type MockRequest, cite, requestDocuments, requestImages, requestPrompt, startMockApi } from './helpers/mockMessagesApi';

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
    it('a large amount printed to the rupee disagrees with one a rupee off, whatever the engine’s precision', () => {
      // the allowance for rounding in the arithmetic is far below a rupee, not a share of the amount
      const amount = (precision: number | null) => ({ value: 2_471_836_519, precision });
      const PAISE = 1 / 100;
      for (const p of [PAISE, 1, null]) expect(secondReadingCompare(amount(p), { value: 2_471_836_518, printed: '2,47,18,36,518', scale: 1 }, 'INR').result).toBe('disagrees');
      expect(secondReadingCompare(amount(PAISE), { value: 2_471_836_519, printed: '2,47,18,36,519', scale: 1 }, 'INR').result).toBe('fewer-digits');
      expect(secondReadingCompare(amount(1), { value: 2_471_836_519, printed: '2,47,18,36,519', scale: 1 }, 'INR').result).toBe('agrees');
    });
    it('two sources a rupee apart on a large amount are not the same figure', () => {
      // the engine's own matching of sources: within their printing when printed to the rupee, never "exactly"
      const PAISE = 1 / 100;
      const def = { ...FIELD_MAP['anchor.amount'], tolerance: undefined, absTolerance: undefined };
      const one = (value: number, precision: number) => stated('anchor.amount', null, value, 'INR', 1, null, String(value), '', precision);
      expect(valuesAgree(def, one(2_471_836_519, 1), one(2_471_836_518, 1))).toEqual({ agree: true, exact: false });
      expect(valuesAgree(def, one(2_471_836_519, PAISE), one(2_471_836_518, PAISE)).agree).toBe(false);
      expect(valuesAgree(def, one(2_471_836_519, PAISE), one(2_471_836_519, PAISE))).toEqual({ agree: true, exact: true });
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
      // a rupee changed on a large amount is a changed value too
      const INCOME = variant((c) => (c.fieldKey === 'fin.totalIncome' && c.period === 'FY2026' ? { ...c, value: 4_512_310_000, rawText: '4,512.31' } : c));
      const incomeEvents = await recorded(INCOME);
      const income = runCase(INCOME, incomeEvents).fields['fin.totalIncome@FY2026'];
      expect(secondConflict(income)).toBe(true);
      const useIncome = useSecondReadingEvent(income, 'The page prints 4,512.30', (c) => `${c.fileName} p.${c.page}`)!;
      expect(runCase(INCOME, [...incomeEvents, makeEvent(incomeEvents, useIncome.type, ANALYST, useIncome.fields)]).fields[income.id].override!.citation).toMatchObject({ page: 3 });
      const rupee = [...incomeEvents, makeEvent(incomeEvents, useIncome.type, ANALYST, { ...useIncome.fields, after: 4_512_300_001 })];
      expect(runCase(INCOME, rupee).fields[income.id].override!.citation).toBeUndefined();
      // reopened, a value the person changed by a rupee was the person's own: the reading is not turned down with it
      const reopenedRupee = [...rupee, makeEvent(rupee, 'exception-reopened', REVIEWER, { target: { kind: 'exception', id: `conflict:${income.id}` }, reason: 'Checked against the page', payload: { fieldId: income.id } })];
      const rupeeBack = runCase(INCOME, reopenedRupee);
      expect(rupeeBack.state.declinedSecondReadings[income.id] ?? []).toHaveLength(0);
      expect(rupeeBack.state.secondReadings[income.id]).toBeDefined();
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
      // a note approved as the engine allows: the recommendation written, submitted, approved by another person
      const ANALYST_ = DEMO_USERS.find((u) => u.role === 'analyst')!;
      const approved: ReviewEvent[] = [];
      approved.push(makeEvent(approved, 'narrative-edited', ANALYST_, { target: { kind: 'section', id: 'recommendation' }, after: 'Apply.', reason: 'Recommendation', at: AT }));
      approved.push(makeEvent(approved, 'note-submitted', ANALYST_, { target: { kind: 'case', id: DATA.caseId }, reason: 'For approval', at: AT }));
      approved.push(makeEvent(approved, 'note-approved', APPROVER, { target: { kind: 'case', id: DATA.caseId }, reason: 'Approved', at: AT }));
      expect(replay(DATA.baseParams, approved).note.status).toBe('approved');
      const n = approved.length;
      const events = await recorded(DATA, reader, approved);
      expect(events[n].version).toBe(events[n - 1].version + 1);
      const s = replay(DATA.baseParams, events);
      expect(s.note.status).toBe('draft');
      expect(s.note.comment).toMatch(/^Changed after approval \(second readings recorded/);
      expect(s.changes.fields['issue.priceBandHigh']).toBe(events[n].version);
      expect(Object.keys(s.secondReadings).sort()).toEqual(secondFields({ fields: base.fields, docs: DOCS }).map((f) => f.id).sort());
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('a scanned page, read from its image', () => {
    const ANALYST = DEMO_USERS.find((u) => u.role === 'analyst')!;
    const AT = '2026-10-16T09:00:00+05:30';
    // the cover and the statement page were read by OCR; the statement page also gives revenue,
    // other income and profit before tax, so total income has a check that adds it up
    const DOCS_IMG = DOCS.map((d) => (d.docId === 'rhp' ? { ...d, ocrPages: [1, 3] } : d));
    const corpusImg = new CaseCorpus(buildCorpus(buildPagesFile(DOCS_IMG, PARSED), DOCS_IMG), DOCS_IMG);
    const ocr = (c: Candidate): Candidate => ({ ...c, method: 'ocr', confidence: 0.9 });
    const IMG: CaseData = {
      ...DATA,
      docs: DOCS_IMG,
      candidates: [
        ...DATA.candidates.map((c) => (c.citation.page === 1 || c.citation.page === 3 ? ocr(c) : c)),
        ocr(stated('issue.priceBandLow', null, 652, 'INR_PER_SHARE', 1, null, '652', 'PRICE BAND: ₹ 652 TO ₹ 700', 1)),
        ocr(stated('fin.revenue', 'FY2026', 4_437_910_000, 'INR', 3, SUMMARY, '4,437.91', 'Revenue from operations 4,437.91', 10_000)),
        ocr(stated('fin.otherIncome', 'FY2026', 74_390_000, 'INR', 3, SUMMARY, '74.39', 'Other income 74.39', 10_000)),
        ocr(stated('fin.pbt', 'FY2026', 425_100_000, 'INR', 3, SUMMARY, '425.10', 'Profit before tax 425.10', 10_000)),
      ],
    };
    const withValues = (data: CaseData, values: Record<string, number>): CaseData => ({
      ...data,
      candidates: data.candidates.map((c) => {
        const id = c.period ? `${c.fieldKey}@${c.period}` : c.fieldKey;
        return id in values ? { ...c, value: values[id] } : c;
      }),
    });
    /** Four tiles of a made-up one-pixel image. */
    const TILE: PageTile = { mediaType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' };
    const pageImages = async () => [TILE, TILE, TILE, TILE];

    /** What the stand-in reads on an image: the value, its unit and the words beside it. */
    type Seen = { value: string; unit: string; quote: string } | null;
    const imageReply = (req: MockRequest, seen: (item: string) => Seen): { kind: 'reply'; blocks: MockBlock[] } => {
      const items = [...requestPrompt(req).matchAll(/^(\d+)\. (.+)$/gm)].map((m) => m[2]);
      return {
        kind: 'reply',
        blocks: [
          {
            text: items
              .map((item, i) => {
                const a = seen(item);
                return a ? `${i + 1}. value: ${a.value}\n${i + 1}. unit: ${a.unit}\n${i + 1}. quote: ${a.quote}` : `${i + 1}. value: NOT FOUND\n${i + 1}. unit: none\n${i + 1}. quote: none`;
              })
              .join('\n'),
          },
        ],
      };
    };
    /** Reads the page images as printed, with the figures given changed. */
    const eyes =
      (misread: Record<string, string> = {}) =>
      (item: string): Seen => {
        const at = (k: string, printed: string) => misread[k] ?? printed;
        if (item.startsWith('Price band - cap')) return { value: at('cap', '700'), unit: '₹ per share', quote: `PRICE BAND: ₹ ${at('floor', '652')} TO ₹ ${at('cap', '700')} PER EQUITY SHARE` };
        if (item.startsWith('Price band - floor')) return { value: at('floor', '652'), unit: '₹ per share', quote: `PRICE BAND: ₹ ${at('floor', '652')} TO ₹ ${at('cap', '700')} PER EQUITY SHARE` };
        if (item.startsWith('Total income') && item.includes('2026')) return { value: at('total', '4,512.30'), unit: '₹ million', quote: `Total income ${at('total', '4,512.30')} 3,918.64` };
        if (item.startsWith('Total income')) return { value: '3,918.64', unit: '₹ million', quote: `Total income ${at('total', '4,512.30')} 3,918.64` };
        if (item.startsWith('Revenue from operations') && item.includes('2026')) return { value: at('revenue', '4,437.91'), unit: '₹ million', quote: `Revenue from operations ${at('revenue', '4,437.91')}` };
        if (item.startsWith('Other income')) return { value: '74.39', unit: '₹ million', quote: 'Other income 74.39' };
        if (item.startsWith('Profit before tax')) return { value: '425.10', unit: '₹ million', quote: 'Profit before tax 425.10' };
        if (item.startsWith('Profit after tax') && item.includes('2026')) return { value: '318.75', unit: '₹ million', quote: 'Profit for the year 318.75 274.12' };
        if (item.startsWith('Profit after tax')) return { value: '274.12', unit: '₹ million', quote: 'Profit for the year 318.75 274.12' };
        return null;
      };

    async function recorded(data: CaseData, seen: (item: string) => Seen, only?: string[]): Promise<ReviewEvent[]> {
      api.handle((req) => (requestImages(req).length ? imageReply(req, seen) : reply(req, reader)));
      const r = runCase(data);
      const fields = only ? only.map((id) => r.fields[id]) : undefined;
      const run = await readAgain(corpusImg, { fields: r.fields, docs: r.docs }, call, { pageImages, fields });
      const ev = secondReadingsEvent(corpusImg, r, run, data.caseId, { reader: 'stand-in' });
      return [makeEvent([], ev.type, ANALYST, { ...ev.fields, at: AT })];
    }

    it('renders the page as for OCR and cuts it into four tiles that overlap', () => {
      expect(imageScale(612)).toBe(4);
      expect(imageScale(1000)).toBe(2.6);
      expect(imageScale(2900)).toBe(1);
      const tiles = tileBoxes(2600, 3677);
      expect(tiles).toEqual([
        { x: 0, y: 0, w: 1348, h: 1887 },
        { x: 1252, y: 0, w: 1348, h: 1887 },
        { x: 0, y: 1791, w: 1348, h: 1886 },
        { x: 1252, y: 1791, w: 1348, h: 1886 },
      ]);
    });

    it('renders a page of any shape small enough that no tile is larger than the model reads whole', () => {
      // one token for each 28-pixel block, 2,576 pixels on the long edge at most
      expect(imageTokens(1348, 2188)).toBe(49 * 79);
      expect(fitsImageLimit(2576, 10)).toBe(true);
      expect(fitsImageLimit(2577, 10)).toBe(false);
      expect(fitsImageLimit(2200, 2200)).toBe(false);
      // an ordinary page keeps the OCR scale
      expect(pageImageScale(612, 792)).toBe(imageScale(612));
      // a tall strip (bound by the edge) and a large sheet (bound by the tokens): smaller, and only as much as needed
      for (const [w, h] of [
        [500, 2200],
        [4000, 4000],
      ]) {
        const s = pageImageScale(w, h);
        expect(s).toBeLessThan(imageScale(w));
        const at = (k: number) => tileBoxes(Math.ceil(w * k), Math.ceil(h * k));
        expect(at(s).every((t) => fitsImageLimit(t.w, t.h))).toBe(true);
        expect(at(s * 1.01).every((t) => fitsImageLimit(t.w, t.h))).toBe(false);
      }
    });

    it('sends each tile after a line that names the page without a date, refuses to shrink a tile, and asks no image twice', async () => {
      const at = api.requests.length;
      api.handle((req) => (requestImages(req).length ? imageReply(req, () => null) : reply(req, reader)));
      const r = runCase(IMG);
      const run = await readAgain(corpusImg, { fields: r.fields, docs: r.docs }, call, { pageImages });
      const sent = api.requests.slice(at).filter((q) => requestImages(q).length);
      // the cover and the statement page: one request each, none asked again after NOT FOUND
      expect(sent).toHaveLength(2);
      for (const q of sent) {
        const imgs = requestImages(q);
        expect(imgs).toHaveLength(4);
        imgs.forEach((im, i) => {
          expect(im.label).toMatch(new RegExp(`^S\\d+ .+, page [13] \\(image, part ${i + 1} of 4\\)$`));
          expect(im.transformations).toEqual({ oversized_image: 'error' });
        });
        expect(requestDocuments(q)).toEqual([]);
        // the stand-in takes the question from the last text block, not the labels of the images
        expect(requestPrompt(q)).toMatch(/^Find each of these \d+ values? on the page shown in the images\./);
        const said = withoutPages(q);
        for (const x of numbersIn(said).filter((x) => !['1', '2', '3', '4'].includes(x))) expect(['652', '700', '4512.3', '4437.91', '74.39', '425.1', '318.75']).not.toContain(x);
        expect(said).not.toMatch(/2026-09-30|September 30|v7-final|draft seven/);
      }
      const income = run.readings.find((x) => x.fieldId === 'fin.totalIncome@FY2026')!;
      expect(income).toMatchObject({ outcome: 'not-found', attempts: 1 });
      expect(run.cited[income.fieldId].mode).toBe('image');
    });

    it('checks what an image answer can show: one figure, in the words quoted, with a scale for an amount', () => {
      const inr = { unit: 'INR' as const };
      expect(checkImageAnswer(inr, { value: '4,512.30', unit: '₹ million', quote: 'Total income 4,512.30 3,918.64' })).toMatchObject({ verified: true, value: 4_512_300_000, scale: 1e6, printed: '4,512.30' });
      expect(checkImageAnswer(inr, { value: '4,512.30', unit: '₹ million' }).verified).toBe(false);
      expect(checkImageAnswer(inr, { value: '4,512.30', unit: '₹ million', quote: 'Total income 4,512.80' }).checks.find((c) => !c.ok)?.text).toBe('The figure 4,512.30 is not in the words quoted');
      expect(checkImageAnswer(inr, { value: '4,512.30', unit: 'none', quote: 'Total income 4,512.30' }).checks.find((c) => !c.ok)?.text).toBe('The answer gives no scale for the amount');
      expect(checkImageAnswer({ unit: 'INR_PER_SHARE' }, { value: '652 to 700', unit: '₹', quote: '₹ 652 TO ₹ 700' }).verified).toBe(false);
      expect(checkImageAnswer({ unit: 'SHARES' }, { value: '96.35', unit: 'lakh Equity Shares', quote: 'up to 96.35 lakh Equity Shares' })).toMatchObject({ verified: true, value: 9_635_000 });
      expect(checkImageAnswer(inr, { value: 'NOT FOUND', unit: 'none', quote: 'none' }).found).toBe(false);
    });

    it('confirms a single-source value the image reading agrees with, labelled as read from the page image', async () => {
      const events = await recorded(IMG, eyes(), ['issue.priceBandHigh']);
      const r = runCase(IMG, events);
      expect(r.state.secondReadings['issue.priceBandHigh']).toMatchObject({ mode: 'image', outcome: 'read', quote: 'PRICE BAND: ₹ 652 TO ₹ 700 PER EQUITY SHARE', citation: { page: 1, locator: 'read from the page image' } });
      expect(r.fields['issue.priceBandHigh']).toMatchObject({ status: 'validated', agreement: 'second-reading', secondReading: { effect: 'confirmed' } });
      expect(r.fields['issue.priceBandHigh'].notes).toContain('A second reading by claude-opus-5-5 on 2026-10-16 (rhp.pdf p.1, page image) agrees: 700');
    });

    it('makes a disagreement a conflict only when a check passes with the AI’s value and fails with the engine’s', async () => {
      expect(runCase(IMG).checks.find((c) => c.id === 'pl-income@FY2026')).toMatchObject({ status: 'pass', confirms: true });
      const MIS = withValues(IMG, { 'fin.totalIncome@FY2026': 4_512_800_000 });
      const events = await recorded(MIS, eyes(), ['fin.totalIncome@FY2026']);
      const r = runCase(MIS, events);
      const f = r.fields['fin.totalIncome@FY2026'];
      expect(f).toMatchObject({ status: 'conflict', value: 4_512_800_000, secondReading: { effect: 'conflict', oneDigitApart: true } });
      expect(f.conflict!.explanation).toMatch(/from the page image.*The check "Total income adds up \(.+\)" passes with the AI's value and fails with the engine's/);
      expect(r.exceptions.find((e) => e.id === 'conflict:fin.totalIncome@FY2026')!.citations).toEqual([f.primary!.citation]);
    });

    it('counts nothing when the checks back the engine’s value: a note, no exception, no status change', async () => {
      const events = await recorded(IMG, eyes({ total: '4,512.80' }), ['fin.totalIncome@FY2026']);
      const r = runCase(IMG, events);
      const f = r.fields['fin.totalIncome@FY2026'];
      expect(f.status).toBe(runCase(IMG).fields[f.id].status);
      expect(f.secondReading).toMatchObject({ result: 'disagrees', effect: 'backed' });
      expect(f.notes!.some((n) => /not counted: the checks agree with the engine's value \(Total income adds up/.test(n))).toBe(true);
      expect(r.exceptions.filter((e) => e.fieldId === f.id && e.status === 'open')).toEqual([]);
    });

    it('raises an exception, changes nothing and lets no check confirm a value when no equality tells the two apart', async () => {
      // only the price band checks use the cap, and they never confirm a value
      const events = await recorded(IMG, eyes({ cap: '790' }), ['issue.priceBandHigh']);
      const r = runCase(IMG, events);
      const cap = r.fields['issue.priceBandHigh'];
      expect(cap).toMatchObject({ status: runCase(IMG).fields[cap.id].status, value: 700, secondReading: { effect: 'unconfirmed' } });
      const ex = r.exceptions.find((e) => e.id === 'second-reading:issue.priceBandHigh')!;
      expect(ex).toMatchObject({ type: 'second-reading-unconfirmed', severity: 'medium', status: 'open' });
      expect(ex.detail).toContain('A second reading of the page image (rhp.pdf p.1) reads 790; the engine read 700; no check could confirm either value');
      expect(ex.citations).toEqual([cap.primary!.citation]);
      // and a check that passes with the value confirms it no more
      const fields = structuredClone(runCase(IMG).fields);
      for (const id of ['fin.totalIncome@FY2026', 'fin.revenue@FY2026', 'fin.otherIncome@FY2026']) fields[id].status = 'single-source';
      const plain = structuredClone(fields);
      runCrossChecks(plain, runCase(IMG).resolved.periods);
      expect(plain['fin.totalIncome@FY2026'].status).toBe('validated');
      fields['fin.totalIncome@FY2026'].secondReading = { ...cap.secondReading!, reading: { ...cap.secondReading!.reading, fieldId: 'fin.totalIncome@FY2026' } };
      runCrossChecks(fields, runCase(IMG).resolved.periods);
      expect(fields['fin.totalIncome@FY2026'].status).toBe('single-source');
      expect(fields['fin.revenue@FY2026'].status).toBe('single-source');
    });

    it('weighs the disagreeing image readings of one page together', async () => {
      // the engine misread both total income and revenue; read right together they add up again
      const MIS2 = withValues(IMG, { 'fin.totalIncome@FY2026': 4_512_800_000, 'fin.revenue@FY2026': 4_437_990_000 });
      const both = runCase(MIS2, await recorded(MIS2, eyes(), ['fin.totalIncome@FY2026', 'fin.revenue@FY2026']));
      expect(both.fields['fin.totalIncome@FY2026'].secondReading?.effect).toBe('conflict');
      expect(both.fields['fin.revenue@FY2026'].secondReading?.effect).toBe('conflict');
      // one at a time, neither would add up with the other's misread figure
      const one = runCase(MIS2, await recorded(MIS2, eyes(), ['fin.totalIncome@FY2026']));
      expect(one.fields['fin.totalIncome@FY2026']).toMatchObject({ status: runCase(MIS2).fields['fin.totalIncome@FY2026'].status, secondReading: { effect: 'unconfirmed' } });
    });

    it('uses an image reading’s value only when a person accepts it, cited on the page and the words read from the image', async () => {
      const MIS = withValues(IMG, { 'fin.totalIncome@FY2026': 4_512_800_000 });
      const events = await recorded(MIS, eyes(), ['fin.totalIncome@FY2026']);
      const f = runCase(MIS, events).fields['fin.totalIncome@FY2026'];
      const use = useSecondReadingEvent(f, 'The page image prints 4,512.30', (c) => `${c.fileName} p.${c.page}`)!;
      const used = [...events, makeEvent(events, use.type, ANALYST, use.fields)];
      expect(runCase(MIS, used).fields[f.id].override!.citation).toMatchObject({ page: 3, locator: 'read from the page image', excerpt: 'Total income 4,512.30 3,918.64' });
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('the third score of the holdout run', () => {
    // the same made-up case, read from its text, and with its cover read by OCR
    const OCR_COVER = DOCS.map((d) => (d.docId === 'rhp' ? { ...d, ocrPages: [1] } : d));
    const TEXT_CASE: BuiltCase = { data: DATA, files: [], parsed: PARSED };
    const IMAGE_CASE: BuiltCase = {
      data: { ...DATA, docs: OCR_COVER, candidates: DATA.candidates.map((c) => (c.citation.page === 1 ? { ...c, method: 'ocr', confidence: 0.9 } : c)) },
      files: [],
      parsed: PARSED,
    };
    const GOLD: GoldField[] = [
      { id: 'issue.priceBandHigh', value: 700, file: 'rhp.pdf', page: 1, evidence: 'PRICE BAND: ₹ 652 TO ₹ 700 PER EQUITY SHARE' },
      { id: 'issue.totalOfferShares', value: 9_635_180, file: 'rhp.pdf', page: 2, evidence: 'Total offer of up to 96,35,180 Equity Shares' },
      { id: 'fin.totalIncome@FY2026', value: 4_512_300_000, file: 'rhp.pdf', page: 3, evidence: 'Total income 4,512.30 3,918.64' },
      { id: 'fin.pat@FY2026', value: 318_750_000, file: 'rhp.pdf', page: 3, evidence: 'Profit for the year 318.75 274.12' },
    ];
    const matches = (_id: string, v: unknown, g: GoldField) => (typeof v === 'number' && typeof g.value === 'number' ? Math.abs(v - g.value) < 0.5 : v === g.value);
    const outcome = (f: FieldRecord | undefined, g: GoldField): Outcome =>
      !f || f.value === null || f.value === undefined || f.status === 'missing' ? 'missing' : f.status === 'conflict' ? 'conflict' : matches(g.id, f.value, g) ? 'correct' : f.status === 'low-confidence' ? 'wrong-flagged' : 'wrong';
    const options = (o: Partial<AiOptions> = {}): AiOptions => ({ live: false, dry: false, reader: 'key', task: 'second', secondSet: 'full', parallel: 2, limitUsd: 15, leftUsd: 15, model: 'claude-opus-5-5', effort: 'medium', baseUrl: '', apiKey: '', halted: null, ...o });
    const TILE: PageTile = { mediaType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' };
    const pageImages = async () => [TILE, TILE, TILE, TILE];
    const score = (built: BuiltCase, o: AiOptions, more: { pageImages?: typeof pageImages } = {}) => scoreSecond({ name: 'made-up', built, result: runCase(built.data), goldFields: GOLD, outcome, matches, options: o, ...more });
    const chosen = (built: BuiltCase) => secondFields(runCase(built.data)).length;

    it('with the key stand-in: every value it can answer agrees, and nothing changes but the confirmations', async () => {
      const s = await score(TEXT_CASE, options());
      expect(s.chosen).toBe(chosen(TEXT_CASE));
      expect(s).toMatchObject({ sent: true, agree: { right: 4, wrong: 0, noKey: 0 }, conflict: { right: 0, wrong: 0, noKey: 0 }, fewerDigits: 0, failedCheck: 0 });
      // it answers only from the answer key: the values without one are not found
      expect(s.notFound).toBe(s.chosen - 4);
      expect(s.notFoundNoKey).toBe(s.chosen - 4);
      expect(s.counts).toEqual(s.before);
      expect(s.confirmed.wrong).toBe(0);
    });

    it('with the wrong-row stand-in: a figure of the same line for the cap is a conflict on a right value (a false alarm)', async () => {
      const s = await score(TEXT_CASE, options({ reader: 'wrong-row' }));
      expect(s.conflict).toEqual({ right: 1, wrong: 0, noKey: 0 });
      expect(s.agree).toEqual({ right: 0, wrong: 0, noKey: 0 });
      expect(s.counts.conflict).toBe(s.before.conflict + 1);
      expect(s.counts.correct).toBe(s.before.correct - 1);
      expect(s.lines.join('\n')).toMatch(/\| issue\.priceBandHigh \| rhp\.pdf p\.1 \| DISAGREES: a conflict for a person \| 700 \| 652 \| 700 \| right \|/);
    });

    it('with the misreading stand-in: a figure misread from the page image is counted nowhere, and only raises an exception', async () => {
      const s = await score(IMAGE_CASE, options({ reader: 'misread' }));
      expect(s.asked.image).toBe(1);
      expect(s.image).toMatchObject({ read: 1, agreed: 0, counted: 0, backed: 0, unconfirmed: { right: 1, wrong: 0, noKey: 0 } });
      expect(s.conflict).toEqual({ right: 0, wrong: 0, noKey: 0 });
      // the text pages are read as the key stand-in reads them
      expect(s.agree.right).toBe(3);
      expect(s.counts).toEqual(s.before);
      const summary = secondSummary([{ name: 'made-up', n: GOLD.length, second: s }], options({ reader: 'misread' })).join('\n');
      expect(summary).toContain('Misreading stand-in (images): 1 read, counted 0 (expected 0), agreed 0 (expected 0), backed by the checks 0, unconfirmed 1');
      expect(summary).toContain('Reader: the stand-in, not a model. Live numbers pending');
    });

    it('refuses a live run over what is left of the limit before any request, stops on a fatal error, and sends every tile unshrunk', async () => {
      const live = (o: Partial<AiOptions> = {}) => options({ live: true, baseUrl: api.url, apiKey: 'made-up-key-for-the-local-stand-in', parallel: 1, ...o });
      const plan = planSecondAi({ name: 'made-up', built: IMAGE_CASE, result: runCase(IMAGE_CASE.data), options: live() }).mostUsd!;
      expect(plan).toBeGreaterThan(0);
      let at = api.requests.length;
      const refused = await score(IMAGE_CASE, live({ leftUsd: plan / 2 }), { pageImages });
      expect(refused.sent).toBe(false);
      expect(refused.skipped).toMatch(/over what is left of the limit/);
      expect(refused.counts).toEqual(refused.before);
      expect(api.requests.length).toBe(at);

      // a key the service does not accept stops the run at its first request, and no case is sent after it
      api.handle(() => ({ kind: 'error', status: 401, type: 'authentication_error', message: 'invalid x-api-key' }));
      const o = live();
      const failed = await score(IMAGE_CASE, o, { pageImages });
      expect(api.requests.length - at).toBe(1);
      expect(failed.errors).toBeGreaterThan(0);
      expect(failed.lines.join('\n')).toMatch(/the run stopped early \(error/);
      expect(o.halted).toMatch(/stopped on an error/);
      const later = await score(IMAGE_CASE, o, { pageImages });
      expect(later.skipped).toMatch(/no case is sent after/);
      expect(api.requests.length - at).toBe(1);

      // the tiles of a live run go with oversized_image 'error', every one of them
      at = api.requests.length;
      api.handle((req) => (requestImages(req).length ? { kind: 'reply', blocks: [{ text: '1. value: NOT FOUND\n1. unit: none\n1. quote: none' }] } : reply(req, reader)));
      const ok = await score(IMAGE_CASE, live(), { pageImages });
      expect(ok.sent).toBe(true);
      const tiles = api.requests.slice(at).flatMap(requestImages);
      expect(tiles).toHaveLength(4);
      expect(tiles.every((t) => t.transformations?.oversized_image === 'error')).toBe(true);
    });
  });
});

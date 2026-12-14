// How the answers of a "find a value" request are read and what the requests carry (work package 3).
//   - In the numbered form (several values in one request) a model often writes only the first line
//     of an answer with its number and indents the rest ("1. value: ..." then "   unit: ..."). Those
//     lines belong to the answer above them; dropped, an amount printed in ₹ million came back
//     checked as that many rupees.
//   - An amount whose answer states no scale, cited on a page that prints its amounts in million,
//     crore, lakh or billion, cannot be read as rupees.
//   - A request describes a page only by what the analyst did not type: its source key, the kind of
//     document, its rank in the source hierarchy and the page number; never the title, version label
//     or version date given to a document when it was added.
// The model is the stand-in Messages API. Every page here is made up: the company, the dates and
// the figures belong to no real offer.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { callClaude, type AiCall } from '../src/engine/ai/claude';
import { buildCorpus, buildPagesFile, type CorpusPage } from '../src/engine/ai/corpus';
import { CaseCorpus, NO_AI_DRAFT, askDocuments, draftInput, draftNarrative, findFieldValue, findValues } from '../src/engine/ai/tasks';
import { DOC_TYPE_LABELS } from '../src/engine/catalog/sources';
import { DEFAULT_PARAMS } from '../src/engine/params';
import { runCase, type CaseData } from '../src/engine/pipeline';
import type { Candidate, FieldRecord, Line, ParsedDocument, ParsedPage, SourceDocument } from '../src/engine/types';
import { type MockApi, type MockBlock, type MockRequest, cite, startMockApi } from './helpers/mockMessagesApi';

// ---------------------------------------------------------------------------------------------
// Made-up pages
// ---------------------------------------------------------------------------------------------

/** A line of text cells: [x, text] pairs; a cell is five points wide per character. */
function line(y: number, ...cells: [number, string][]): Line {
  const cs = cells.map(([x0, text]) => ({ text, x0, x1: x0 + text.length * 5, y, h: 9 }));
  return { y, x0: cs[0].x0, x1: cs[cs.length - 1].x1, h: 9, text: cs.map((c) => c.text).join(' '), cells: cs };
}
function page(lines: Line[], pageNo: number, section: string | null = null): ParsedPage {
  return { pageNo, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section };
}
/** A figure cell that ends at the given right edge, as figures in a column do. */
const fig = (right: number, text: string): [number, string] => [right - text.length * 5, text];
const C = [370, 460, 550]; // the right edges of three columns of figures
const row = (y: number, label: string, ...figures: string[]): Line => line(y, [60, label], ...figures.map((f, i) => fig(C[i], f)));
const YEARS = (y: number) => line(y, [60, 'Particulars'], fig(C[0], 'Fiscal 2026'), fig(C[1], 'Fiscal 2025'), fig(C[2], 'Fiscal 2024'));
const prose = (y: number, text: string) => line(y, [60, text]);

function sourceDocument(docId: string, docType: SourceDocument['docType'], pageCount: number, rank: number, typed: Partial<Pick<SourceDocument, 'title' | 'versionLabel' | 'versionDate'>> = {}): SourceDocument {
  return {
    docId, fileName: `${docId}.pdf`, docType, title: docId, versionLabel: '', versionDate: null, sourceOwner: '', confidentiality: 'PUBLIC', checksumSha256: '', sizeBytes: 0,
    mediaType: 'application/pdf', ingestedAt: '2026-10-14T10:00:00+05:30', ingestedBy: 'u', pageCount, ocrPages: [], hierarchyRank: rank, ...typed,
  };
}
const parsedOf = (docId: string, pages: ParsedPage[]): ParsedDocument => ({ docId, pages, printedPageIndex: {}, sections: [], warnings: [] });

const SUMMARY = 'SUMMARY OF FINANCIAL INFORMATION';
const REVENUE_ROW = 'Revenue from operations 3,482.15 2,917.64 2,406.08';
const PBT_ROW = 'Profit before tax 418.72 356.09 297.31';

const OFFER_PAGES: ParsedPage[] = [
  page(
    [
      prose(750, 'SUMMARY OF RESTATED STATEMENT OF PROFIT AND LOSS'),
      line(736, [430, '(₹ in million)']),
      YEARS(722),
      row(706, 'Revenue from operations', '3,482.15', '2,917.64', '2,406.08'),
      row(694, 'Profit before tax', '418.72', '356.09', '297.31'),
    ],
    1,
    SUMMARY,
  ),
  // an amount printed in rupees, on a page that names no scale
  page([prose(750, 'TERMS OF THE OFFER'), prose(730, 'The Offer size at the cap price is ₹ 863,415,250.')], 2, 'TERMS OF THE OFFER'),
];

/** A value the readers left empty. */
const gap = (fieldKey: string, label: string, period: string | null, group: FieldRecord['group'] = 'financial'): FieldRecord =>
  ({ id: `${fieldKey}@${period ?? 'none'}`, fieldKey, label, period, unit: 'INR', status: 'missing', candidates: [], primary: null, group, mandatory: 'critical' }) as unknown as FieldRecord;

describe('the answers of a find request, and what a request carries', () => {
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
  describe('the scale of an amount', () => {
    const docs = [sourceDocument('offer', 'RHP', OFFER_PAGES.length, 1)];
    const corpus = new CaseCorpus(buildCorpus(buildPagesFile(docs, { offer: parsedOf('offer', OFFER_PAGES) }), docs), docs);
    const statement = [corpus.page('offer', 1)!];
    const hitsOf = (pages: CorpusPage[]) => pages.map((p) => ({ docId: p.docId, page: p.page, score: 1 }));
    const fields = [gap('fin.revenue', 'Revenue from operations', 'FY2026'), gap('fin.pbt', 'Profit before tax', 'FY2026')];
    const answer = (req: MockRequest, n: string, value: string, quote: string, rest: string): MockBlock[] => [{ text: `${n}value: ` }, { text: value, citations: [cite(req, quote)!] }, { text: rest }];

    it('gives the indented lines of a numbered answer to the answer above them', async () => {
      api.handle((req) => ({
        kind: 'reply',
        blocks: [
          ...answer(req, '1. ', '3,482.15', REVENUE_ROW, '\n   unit: ₹ million\n   where: S1 page 1, revenue row\n'),
          ...answer(req, '2. ', '418.72', PBT_ROW, '\n   unit: ₹ million\n   where: S1 page 1, profit before tax row\n'),
        ],
      }));
      const out = await findValues(corpus, statement, hitsOf(statement), fields, call);
      expect(out.map((r) => r.answer)).toEqual([
        { value: '3,482.15', unit: '₹ million', where: 'S1 page 1, revenue row' },
        { value: '418.72', unit: '₹ million', where: 'S1 page 1, profit before tax row' },
      ]);
      expect(out.map((r) => r.scale)).toEqual([1e6, 1e6]);
      expect(out.map((r) => r.value)).toEqual([3_482_150_000, 418_720_000]);
      expect(out.map((r) => r.verified)).toEqual([true, true]);
    });

    it('turns away an amount whose answer states no scale when the cited page prints one', async () => {
      // numbered as asked, but "unit: none"
      api.handle((req) => ({
        kind: 'reply',
        blocks: [...answer(req, '1. ', '3,482.15', REVENUE_ROW, '\n1. unit: none\n1. where: S1 page 1\n'), ...answer(req, '2. ', '418.72', PBT_ROW, '\n2. unit: none\n2. where: S1 page 1\n')],
      }));
      const many = await findValues(corpus, statement, hitsOf(statement), fields, call);
      expect(many.map((r) => r.verified)).toEqual([false, false]);
      for (const r of many) expect(r.checks.filter((c) => !c.ok).map((c) => c.text)).toEqual(['The answer gives no scale, but the page prints amounts in "million"']);

      // the one-value form, the same way; a rupee sign on the value line is the currency, not a scale
      for (const [value, unit] of [['418.72', 'none'], ['₹ 418.72', 'none'], ['418.72', '']]) {
        api.handle((req) => ({ kind: 'reply', blocks: answer(req, '', value, PBT_ROW, `\n${unit ? `unit: ${unit}\n` : ''}where: S1 page 1\n`) }));
        const [one] = await findValues(corpus, statement, hitsOf(statement), [fields[1]], call);
        expect(one.found).toBe(true);
        expect(one.verified, `${value} / ${unit}`).toBe(false);
        expect(one.checks.filter((c) => !c.ok).map((c) => c.text)).toEqual(['The answer gives no scale, but the page prints amounts in "million"']);
      }
    });

    it('does not take a bare currency on the unit line for a scale when the cited page prints one', async () => {
      // "unit: ₹" names the currency only; on a page in ₹ million the amount would be a million times too small
      for (const unit of ['₹', 'INR', 'Rs.', 'rupees', 'Indian Rupees']) {
        api.handle((req) => ({ kind: 'reply', blocks: answer(req, '', '418.72', PBT_ROW, `\nunit: ${unit}\nwhere: S1 page 1\n`) }));
        const [one] = await findValues(corpus, statement, hitsOf(statement), [fields[1]], call);
        expect(one.found).toBe(true);
        expect(one.verified, unit).toBe(false);
        expect(one.checks.filter((c) => !c.ok).map((c) => c.text)).toEqual([`The answer gives no scale (only the currency, "${unit}"), but the page prints amounts in "million"`]);
      }
      // the numbered form, the same way
      api.handle((req) => ({ kind: 'reply', blocks: [...answer(req, '1. ', '3,482.15', REVENUE_ROW, '\n1. unit: ₹\n1. where: S1 page 1\n'), ...answer(req, '2. ', '418.72', PBT_ROW, '\n2. unit: INR\n2. where: S1 page 1\n')] }));
      const many = await findValues(corpus, statement, hitsOf(statement), fields, call);
      expect(many.map((r) => r.verified)).toEqual([false, false]);
      // a currency with its scale is a scale
      api.handle((req) => ({ kind: 'reply', blocks: answer(req, '', '418.72', PBT_ROW, '\nunit: INR million\nwhere: S1 page 1\n') }));
      const [scaled] = await findValues(corpus, statement, hitsOf(statement), [fields[1]], call);
      expect(scaled).toMatchObject({ verified: true, scale: 1e6, value: 418_720_000 });
    });

    it('still reads an amount as rupees where the page prints no scale', async () => {
      const terms = [corpus.page('offer', 2)!];
      for (const unit of ['none', '₹']) {
        api.handle((req) => ({ kind: 'reply', blocks: answer(req, '', '863,415,250', 'The Offer size at the cap price is ₹ 863,415,250.', `\nunit: ${unit}\nwhere: S1 page 2\n`) }));
        const [r] = await findValues(corpus, terms, hitsOf(terms), [gap('issue.sizeAtCap', 'Offer size at cap price', null, 'issue')], call);
        expect(r).toMatchObject({ verified: true, scale: 1, value: 863_415_250 });
        expect(r.checks.find((c) => c.text.startsWith('Scale'))).toEqual({ ok: true, text: 'Scale: ₹' });
      }
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('what a request says about a page', () => {
    // what an analyst typed when adding the files: none of it may reach a model
    const TYPED = {
      offer: { title: 'Offer document - internal committee pack, desk ticket note', versionLabel: 'second desk-only revision', versionDate: '2026-11-19' },
      notice: { title: 'Exchange notice - forwarded by our syndicate contact', versionLabel: 'as received by mail', versionDate: '2026-11-23' },
    };
    const NOTICE_PAGES = [page([prose(750, 'ISSUE INFORMATION'), prose(730, 'Price Range Rs. 318 to Rs. 334 per Equity Share')], 1)];
    const docs = [sourceDocument('offer', 'RHP', OFFER_PAGES.length, 1, TYPED.offer), sourceDocument('notice', 'EXCHANGE_ISSUE_INFO', 1, 2, TYPED.notice)];
    const corpus = new CaseCorpus(buildCorpus(buildPagesFile(docs, { offer: parsedOf('offer', OFFER_PAGES), notice: parsedOf('notice', NOTICE_PAGES) }), docs), docs);
    const typedText = Object.values(TYPED).flatMap((t) => [t.title, t.versionLabel, t.versionDate]);

    /** Every request since `at` describes each page only by its key, kind of document, rank and page, and carries nothing typed. */
    const expectOnlyWhatWasNotTyped = (at: number) => {
      const sent = api.requests.slice(at);
      expect(sent.length).toBeGreaterThan(0);
      for (const req of sent) {
        const body = JSON.stringify(req.body);
        for (const t of typedText) expect(body).not.toContain(t);
        const blocks = req.body.messages[0].content.filter((c: { type: string }) => c.type === 'document');
        expect(blocks.length).toBeGreaterThan(0);
        for (const b of blocks) {
          const d = docs.find((x) => b.title.startsWith(`${corpus.key(x.docId)} `))!;
          expect(b.title).toMatch(new RegExp(`^${corpus.key(d.docId)} ${DOC_TYPE_LABELS[d.docType]}, page \\d+$`));
          expect(b.context).toBe(`rank ${d.hierarchyRank} in the source hierarchy (1 is the most authoritative)`);
        }
      }
    };

    it('fill gaps: several values in one request', async () => {
      const at = api.requests.length;
      api.handle(() => ({ kind: 'reply', blocks: [{ text: '1. value: NOT FOUND\n1. unit: none\n1. where: -\n2. value: NOT FOUND\n2. unit: none\n2. where: -\n' }] }));
      await findValues(corpus, corpus.pages, corpus.pages.map((p) => ({ docId: p.docId, page: p.page, score: 1 })), [gap('fin.revenue', 'Revenue from operations', 'FY2026'), gap('fin.pbt', 'Profit before tax', 'FY2026')], call);
      expectOnlyWhatWasNotTyped(at);
    });

    it('find a value: one value', async () => {
      const at = api.requests.length;
      api.handle(() => ({ kind: 'reply', blocks: [{ text: 'value: NOT FOUND\nunit: none\nwhere: -\n' }] }));
      await findFieldValue(corpus, gap('issue.sizeAtCap', 'Offer size at cap price', null, 'issue'), [], call);
      expectOnlyWhatWasNotTyped(at);
    });

    it('ask the documents', async () => {
      const at = api.requests.length;
      api.handle((req) => ({ kind: 'reply', blocks: [{ text: 'The price range is Rs. 318 to Rs. 334 per equity share.', citations: [cite(req, 'Price Range Rs. 318 to Rs. 334 per Equity Share')!] }] }));
      const r = await askDocuments(corpus, 'What is the price range of the offer?', call);
      expect(r.verified).toBe(true);
      expectOnlyWhatWasNotTyped(at);
      // a date given only in what was typed about a document supports no figure of an answer
      api.handle((req) => ({ kind: 'reply', blocks: [{ text: 'The exchange notice of 23 November 2026 gives the price range as ' }, { text: 'Rs. 318 to Rs. 334 per Equity Share', citations: [cite(req, 'Price Range Rs. 318 to Rs. 334 per Equity Share')!] }] }));
      const dated = await askDocuments(corpus, 'What is the price range of the offer?', call);
      expect(dated.figures.filter((f) => !f.found).map((f) => f.figure)).toContain('23');
      expect(dated.verified).toBe(false);
    });

    it('draft a section: the facts of the case, never what was typed about a document', async () => {
      const stated = (fieldKey: string, period: string | null, value: number, pageNo: number): Candidate =>
        ({ id: `c-${fieldKey}-${period}`, fieldKey, period, value, unit: 'INR', rawText: String(value), citation: { docId: 'offer', fileName: 'offer.pdf', docType: 'RHP', page: pageNo, section: SUMMARY, excerpt: '' }, confidence: 0.95, method: 'table', hierarchyRank: 1, precision: 10_000 }) as Candidate;
      const data: CaseData = {
        caseId: 'made-up', title: 'Made-up case', createdAt: '2026-10-14T10:00:00+05:30', createdBy: 'u', docs, docNotes: {}, baseParams: DEFAULT_PARAMS, events: [],
        candidates: [stated('fin.revenue', 'FY2026', 3_482_150_000, 1), stated('fin.revenue', 'FY2025', 2_917_640_000, 1), stated('fin.pbt', 'FY2026', 418_720_000, 1)],
      };
      const sections = runCase(data).note.sections.filter((s) => s.applicable && !NO_AI_DRAFT.has(s.id));
      expect(sections.length).toBeGreaterThan(0);
      const at = api.requests.length;
      api.handle(() => ({ kind: 'reply', blocks: [{ text: 'Nothing to add.' }] }));
      for (const s of sections) await draftNarrative(draftInput(s), call);
      const sent = api.requests.slice(at);
      expect(sent).toHaveLength(sections.length);
      for (const req of sent) for (const t of typedText) expect(JSON.stringify(req.body)).not.toContain(t);
    });
  });
});

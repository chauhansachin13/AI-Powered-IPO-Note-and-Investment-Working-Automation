// Tests for the language model layer. The checks (quote on the page, figures in the quotes or
// the section's facts, scale on the page, dates in the quote) are plain code and are tested
// directly. The model calls run the real Anthropic SDK against a local stand-in for the Messages
// API (tests/helpers/mockMessagesApi.ts) with a dummy key, over the real public pages of the
// reference case: no request leaves this machine and no key is needed.

import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runCase, type CaseData, type CaseResult } from '../src/engine/pipeline';
import { AccessIndex } from '../src/engine/security/access';
import { AiError, type AiReply, type AiRequest, callClaude, isAnthropicEndpoint, modelName, supportsAdaptiveThinking, supportsEffort } from '../src/engine/ai/claude';
import { PAGES_FORMAT, type PagesFile, buildCorpus, buildPagesFile, compactPages, spanBox } from '../src/engine/ai/corpus';
import { PageIndex, terms, tokenize } from '../src/engine/ai/search';
import { ASK_SYSTEM, CaseCorpus, DRAFT_SYSTEM, FIND_SYSTEM, NO_AI_DRAFT, answerLines, expandQuery, askDocuments, draftAllowed, draftInput, draftNarrative, draftSupport, findFieldValue, findable, periodWords, sectionLevel } from '../src/engine/ai/tasks';
import { canonicalFigure, checkFigures, datesIn, figuresIn, findSpan, moneyScale, parseDate, quoteHasDate } from '../src/engine/ai/text';
import { parseMarkdown } from '../src/app/ai/markdown';
import { FIELD_MAP } from '../src/engine/catalog/fields';
import type { FieldRecord, NoteSection, ParsedDocument, SourceDocument } from '../src/engine/types';
import { type MockApi, type MockRequest, cite, requestDocuments, requestPrompt, startMockApi } from './helpers/mockMessagesApi';

// ---------------------------------------------------------------------------------------------
// Text checks
// ---------------------------------------------------------------------------------------------

describe('quote check: is the passage on the page', () => {
  const page = 'Price Range Rs. 665 to Rs. 700 per Equity Share\nDiscount Rs. 65 per Equity Share offered to Eligible\nEmployees — “subject to” terms';
  it('finds an exact passage and returns offsets into the page text', () => {
    const s = findSpan(page, 'Rs. 665 to Rs. 700');
    expect(s).not.toBeNull();
    expect(page.slice(s!.start, s!.end)).toBe('Rs. 665 to Rs. 700');
  });
  it('tolerates line breaks, spacing, dash and quote styles and letter case', () => {
    const s = findSpan(page, 'offered to eligible employees - "subject to"');
    expect(s).not.toBeNull();
    expect(page.slice(s!.start, s!.end)).toBe('offered to Eligible\nEmployees — “subject to”');
  });
  it('rejects a passage that is not on the page', () => {
    expect(findSpan(page, 'Price Range Rs. 600 to Rs. 650')).toBeNull();
    expect(findSpan(page, '')).toBeNull();
  });
});

describe('figure check', () => {
  it('compares figures by value: grouping, leading and trailing zeros ignored', () => {
    expect(canonicalFigure('1,21,74,046')).toBe('12174046');
    expect(canonicalFigure('12,174,046')).toBe('12174046');
    expect(canonicalFigure('65.00')).toBe('65');
    expect(canonicalFigure('0.50')).toBe('0.5');
  });
  it('skips labels and list numbers, keeps free-standing figures once', () => {
    const f = figuresIn('1. In FY2026 (S1, 3M2026) revenue was ₹3,626.48 million, against 3,626.48 earlier.').map((x) => x.raw);
    expect(f).toEqual(['3,626.48']);
  });
  it('flags a figure no source contains; years support their two-digit form', () => {
    const checks = checkFigures('Revenue of ₹3,626.48 million in 2025-26 and ₹999 crore of debt', ['Revenue from operations 3626.48 for Fiscal 2026', 'Fiscal 2025']);
    expect(checks).toEqual([
      { figure: '3,626.48', found: true },
      { figure: '2025', found: true },
      { figure: '26', found: true },
      { figure: '999', found: false },
    ]);
  });
  it('reads a price band from a scan as the advertisement reader does, where OCR took the rupee sign for a digit', () => {
    // "₹105 TO ₹111" read as "3105 TO 111": not a legal band as printed (the cap is below the floor), legal without the "3"
    expect(checkFigures('The price band is ₹105 to ₹111', ['PRICE BAND: 3105 TO 111 PER EQUITY SHARE'])).toEqual([
      { figure: '105', found: true },
      { figure: '111', found: true },
    ]);
    // "3105 TO 3111" is legal as printed; the floor and cap as multiples of the face value, printed on
    // the same page, fit only the band without the leading digits
    const quote = 'PRICE BAND: 3105 TO 3111 PER EQUITY SHARE';
    const page = `${quote}\nTHE FLOOR PRICE IS 52.50 TIMES OF THE FACE VALUE OF THE EQUITY SHARES AND THE CAP PRICE IS 55.50 TIMES OF THE FACE VALUE OF THE EQUITY SHARES.`;
    expect(checkFigures('₹105 to ₹111', [{ quote, page }]).every((c) => c.found)).toBe(true);
    expect(checkFigures('₹105 to ₹111', [quote]).some((c) => c.found)).toBe(false);
    // a band printed with its rupee signs supports only its own figures
    expect(checkFigures('₹65 to ₹70', ['Price Band: ₹ 665 to ₹ 700 per equity share']).some((c) => c.found)).toBe(false);
  });
  it('checks numeric calendar dates as whole dates instead of splitting them into decimals', () => {
    expect(checkFigures('Published on 12.10.2026 in the daily.', ['MONDAY, OCTOBER 12, 2026'])).toEqual([
      { figure: '12.10.2026', found: true },
    ]);
    expect(checkFigures('Published on 12.10.2026 in the daily.', ['12.10.2026'])).toEqual([
      { figure: '12.10.2026', found: true },
    ]);
    expect(checkFigures('Published on 12.10.2026 in the daily.', ['Price Band: Rs. 665 to Rs. 700'])).toEqual([
      { figure: '12.10.2026', found: false },
    ]);
  });
});

describe('answer markdown parser', () => {
  it('renders bold, italic, code, bullets and tables while preserving inline citation markers', () => {
    const ast = parseMarkdown([
      { text: 'The price band is **Rs. 665 to Rs. 700**', refs: [1] },
      { text: '.\n\n- **Daily notice (12.10.2026):** Same band', refs: [2] },
      { text: ' and *face value* `Rs. 2` Shares*.\n- **Discount:** Rs. 65.', refs: [] },
    ]);
    expect(ast).toHaveLength(2);
    expect(ast[0].kind).toBe('paragraph');
    if (ast[0].kind === 'paragraph') {
      expect(ast[0].lines[0].map((p) => [p.style, p.text, p.markers.map((m) => m.refs)])).toEqual([
        ['plain', 'The price band is ', []],
        ['bold', 'Rs. 665 to Rs. 700', []],
        ['plain', '', [[1]]],
        ['plain', '.', []],
      ]);
    }
    expect(ast[1].kind).toBe('ul');
    if (ast[1].kind === 'ul') {
      expect(ast[1].items).toHaveLength(2);
      expect(ast[1].items[0][0]).toMatchObject({ style: 'bold', text: 'Daily notice (12.10.2026):' });
      expect(ast[1].items[0][1].markers).toEqual([{ pos: 10, refs: [2] }]);
      expect(ast[1].items[0].some((p) => p.style === 'italic' && p.text === 'face value')).toBe(true);
      expect(ast[1].items[0].some((p) => p.style === 'code' && p.text === 'Rs. 2')).toBe(true);
      expect(ast[1].items[0].map((p) => p.text).join('')).toContain('Shares*.');
    }
  });
  it('hides an unclosed trailing ** only while streaming and keeps raw HTML as literal text', () => {
    const live = parseMarkdown([{ text: 'Band is **Rs. 665', refs: [] }], true);
    expect(live[0].kind === 'paragraph' && live[0].lines[0].map((p) => [p.style, p.text])).toEqual([
      ['plain', 'Band is '],
      ['bold', 'Rs. 665'],
    ]);
    const final = parseMarkdown([{ text: '<b>hi</b> and **unclosed', refs: [] }], false);
    expect(final[0].kind === 'paragraph' && final[0].lines[0][0]).toMatchObject({ style: 'plain', text: '<b>hi</b> and **unclosed' });
  });
});

describe('date and scale reading', () => {
  it('reads the date forms used in Indian offer documents', () => {
    expect(parseDate('14 October 2026')).toBe('2026-10-14');
    expect(parseDate('October 14, 2026')).toBe('2026-10-14');
    expect(parseDate('Wednesday, October 14, 2026')).toBe('2026-10-14');
    expect(parseDate('14th Oct, 2026')).toBe('2026-10-14');
    expect(parseDate('14.10.2026')).toBe('2026-10-14');
    expect(parseDate('14/10/2026')).toBe('2026-10-14');
    expect(parseDate('2026-10-14')).toBe('2026-10-14');
    expect(parseDate('31 February 2026')).toBeNull();
    expect(parseDate('soon')).toBeNull();
  });
  it('checks that a quote states the date', () => {
    expect(quoteHasDate('Bid/Offer Opens on Thursday, October 15, 2026', '2026-10-15')).toBe(true);
    expect(quoteHasDate('Issue Period 15-10-2026 to 19-10-2026', '2026-10-19')).toBe(true);
    expect(quoteHasDate('the 15th of October, 2026', '2026-10-15')).toBe(true);
    expect(quoteHasDate('Bid/Offer Opens on Thursday, October 15, 2026', '2026-10-16')).toBe(false);
  });
  it('reads the scale of an amount', () => {
    expect(moneyScale('₹ million')).toBe(1e6);
    expect(moneyScale('Rs. crore')).toBe(1e7);
    expect(moneyScale('₹ in lakhs')).toBe(1e5);
    expect(moneyScale('₹')).toBe(1);
    expect(moneyScale('%')).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// Page search and the page file
// ---------------------------------------------------------------------------------------------

describe('page search', () => {
  it('tokenizes Indian digit grouping, Devanagari and plurals', () => {
    expect(tokenize('36,48,013 Equity Shares')).toEqual(['3648013', 'equity', 'share']);
    expect(tokenize('Rs.700 per share')).toEqual(['rs', '700', 'per', 'share']);
    expect(tokenize('मूल्य दायरा')).toEqual(['मूल्य', 'दायरा']);
  });
  it('scores word pairs, so a phrase counts for more than its words apart', () => {
    expect(terms('the price band')).toEqual(['price', 'band', 'price band']);
    const idx = new PageIndex(['price of the band instruments and the price list', 'the price band is fixed']);
    expect(idx.search('price band', 2)[0].i).toBe(1);
  });
  it('searches the other usual name of an issue term', () => {
    expect(expandQuery('What is the price band?')).toBe('What is the price band? price range');
    expect(expandQuery('Who is the registrar?')).toBe('Who is the registrar?');
  });
  it('ranks the page with the rarer matching terms first and honours a filter', () => {
    const idx = new PageIndex(['the company and its business', 'anchor investors were allotted shares', 'shares of the company']);
    expect(idx.search('anchor allotment shares', 3)[0].i).toBe(1);
    expect(idx.search('anchor shares', 3, (i) => i !== 1).map((h) => h.i)).toEqual([2]);
    expect(idx.search('nothing matches', 3)).toEqual([]);
  });
});

const doc = (docId: string, confidentiality: SourceDocument['confidentiality']): SourceDocument => ({ docId, confidentiality, title: docId, docType: 'RHP', versionLabel: 'v1', hierarchyRank: 1 }) as SourceDocument;
const parsed = (pages: { text: string; lines: number }[]): ParsedDocument =>
  ({
    pages: pages.map((p, i) => ({ pageNo: i + 1, text: p.text, lines: Array.from({ length: p.lines }, (_, k) => ({ x0: 10.4, x1: 200.2, y: 700 - k * 12, h: 9.04 })) })),
  }) as unknown as ParsedDocument;

describe('page file: only public documents are ever sent', () => {
  it('keeps public pages with line boxes and leaves out internal documents and empty pages', () => {
    const docs = [doc('rhp', 'PUBLIC'), doc('policy', 'CONFIDENTIAL'), doc('exposure', 'RESTRICTED'), doc('note', 'INTERNAL')];
    const p = { rhp: parsed([{ text: 'line one\nline two', lines: 2 }, { text: '  ', lines: 0 }]), policy: parsed([{ text: 'secret', lines: 1 }]), exposure: parsed([{ text: 'limits', lines: 1 }]), note: parsed([{ text: 'x', lines: 1 }]) };
    const file = buildPagesFile(docs, p);
    expect(Object.keys(file.docs)).toEqual(['rhp']);
    expect(file.docs.rhp).toEqual([{ p: 1, t: 'line one\nline two', b: [[10, 700, 201, 9.1], [10, 688, 201, 9.1]] }]);
    expect(compactPages(parsed([{ text: 'a\nb\nc', lines: 2 }]))[0].b).toBeNull(); // boxes kept only when lines align
  });
  it('drops documents taken out of the case, and refuses an unknown file format', () => {
    const docs = [doc('a', 'PUBLIC'), doc('b', 'PUBLIC')];
    const file: PagesFile = { format: PAGES_FORMAT, docs: { a: [{ p: 1, t: 'A', b: null }], b: [{ p: 3, t: 'B', b: null }] } };
    expect(buildCorpus(file, docs, ['a']).map((x) => `${x.docId}:${x.page}`)).toEqual(['b:3']);
    expect(buildCorpus({ ...file, format: 'other' } as unknown as PagesFile, docs)).toEqual([]);
  });
  it('outlines the lines a quoted passage covers', () => {
    const page = { docId: 'a', page: 1, text: 'first line\nsecond line\nthird', boxes: [[10, 700, 100, 9], [12, 688, 120, 9], [10, 676, 50, 9]] };
    const span = findSpan(page.text, 'line second')!;
    expect(spanBox(page, span)).toEqual([10, 686, 120, 709]);
  });
  it('the reference case page file holds public documents only', () => {
    const data = JSON.parse(fs.readFileSync('public/cases/tonbo/case.json', 'utf8')) as CaseData;
    const file = JSON.parse(fs.readFileSync('public/cases/tonbo/pages.json', 'utf8')) as PagesFile;
    expect(file.format).toBe(PAGES_FORMAT);
    const level = new Map(data.docs.map((d) => [d.docId, d.confidentiality]));
    expect(Object.keys(file.docs).length).toBeGreaterThan(5);
    for (const id of Object.keys(file.docs)) expect(level.get(id)).toBe('PUBLIC');
    expect(data.docs.some((d) => d.confidentiality !== 'PUBLIC' && file.docs[d.docId])).toBe(false);
  });
});

describe('page search for a missing value', () => {
  it('finds the capital structure page for the share counts, though it never says "pre-issue" or "post-issue"', async () => {
    // modelled on the prospectuses of round E: the capital structure chapter states "Issued, Subscribed
    // and Paid-Up Share Capital before the Offer", while many other pages print "pre-Issue Equity Shares"
    const capital = [
      'CAPITAL STRUCTURE',
      'The Equity Share capital of our Company as on the date of this Red Herring Prospectus is as set forth below:',
      'A Authorised Share Capital',
      '3,50,00,000 Equity Shares of Face value of ₹10 each 3,500.00',
      'B Issued, Subscribed and Paid-Up Share Capital before the Offer',
      '2,28,55,450 fully paid-up Equity Shares of Face Value of ₹10 each 2,285.55',
      'C Present Offer in terms of this Red Herring Prospectus',
      'Offer of up to 72,76,981 Equity Shares of face value ₹10 each',
      'D Issued, Subscribed and Paid-up Share Capital after the Offer',
      'Up to 2,86,17,281 Equity Shares of Face Value of ₹10 each 2,861.72',
    ].join('\n');
    const others = [
      'Shareholding of our Promoters: name, pre-Issue Equity Shares, % of pre-Issue equity share capital, post-Issue Equity Shares, % of post-Issue equity share capital.',
      'Lock-in of pre-Issue Equity Shares: the entire pre-Issue equity share capital held by persons other than the Promoters shall be locked in for one year.',
      'Top ten shareholders: number of Equity Shares held and % of the pre-Issue equity share capital, two years before the date of this Red Herring Prospectus.',
      "Build-up of the Promoters' shareholding: date of allotment, number of Equity Shares, face value, issue price, % of the pre-Issue and post-Issue equity share capital.",
      'Equity Shares held by the Directors and Key Managerial Personnel: number of pre-Issue Equity Shares and % of the pre-Issue equity share capital.',
      'Shareholding pattern of our Company: category of shareholder, number of fully paid-up Equity Shares, pre-Issue shareholding as a % of total Equity Shares.',
      'Equity Shares pledged: none of the pre-Issue Equity Shares held by the Promoters are pledged or otherwise encumbered.',
      "Minimum Promoters' contribution: 20% of the post-Issue equity share capital, from pre-Issue Equity Shares held by the Promoters.",
    ];
    const business = (n: number) => `Our Company manufactures rubber compounds at two plants in India; section ${n} of our business describes our customers and suppliers.`;
    const texts = [business(1), business(2), ...others.slice(0, 4), capital, ...others.slice(4), business(3), business(4)];
    const docs = [doc('rhp', 'PUBLIC')];
    const file: PagesFile = { format: PAGES_FORMAT, docs: { rhp: texts.map((t, i) => ({ p: i + 1, t, b: null })) } };
    const corpus = new CaseCorpus(buildCorpus(file, docs), docs);
    const notFound = async (): Promise<AiReply> => ({ blocks: [{ text: 'value: NOT FOUND', citations: [] }], text: 'value: NOT FOUND', model: 'stub', requestedModel: 'stub', fallback: false, stopReason: 'end_turn', usage: { inputTokens: 0, outputTokens: 0 } });
    for (const key of ['cap.preIssueShares', 'cap.postIssueShares']) {
      const def = FIELD_MAP[key];
      const f = { id: key, fieldKey: key, label: def.label, group: def.group, period: null, value: null, unit: def.unit, status: 'missing', candidates: [] } as unknown as FieldRecord;
      const r = await findFieldValue(corpus, f, [], notFound);
      expect(r.pages.length, key).toBeLessThan(texts.length);
      expect(r.pages.map((p) => p.page), key).toContain(texts.indexOf(capital) + 1);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Reading the model's answers
// ---------------------------------------------------------------------------------------------

describe('answer lines', () => {
  const c = (n: number) => ({ documentIndex: n, citedText: `q${n}`, start: 0, end: 2 });
  it('gives each line the citations of the text in it', () => {
    const lines = answerLines({
      blocks: [
        { text: '**value:** ', citations: [] },
        { text: '45.77', citations: [c(1)] },
        { text: '\nunit: ₹ per share\nwhere: S1 page 409, NAV per share for Fiscal 2024', citations: [] },
      ],
    });
    expect(lines.map((l) => [l.name, l.value, l.citations.length])).toEqual([
      ['value', '45.77', 1],
      ['unit', '₹ per share', 0],
      ['where', 'S1 page 409, NAV per share for Fiscal 2024', 0],
    ]);
  });
  it('keeps a citation on its own line when a block spans lines', () => {
    const lines = answerLines({ blocks: [{ text: 'value: 781.35\nunit: ₹ million', citations: [c(2)] }] });
    expect(lines[0].citations).toHaveLength(1);
    expect(lines[1].citations).toHaveLength(1); // the block's citation covers both of its lines
    expect(lines[0]).toMatchObject({ own: '', cited: '781.35' });
  });
  it('keeps apart what the model wrote in its own words and the text it cited', () => {
    // the form of a reply seen from Claude Opus 5.5 in the live check: the cited passage, then the value
    const [v] = answerLines({
      blocks: [
        { text: 'value: ', citations: [] },
        { text: 'Price Range Rs. 665 to Rs. 700 per Equity Share', citations: [c(6)] },
        { text: ' → 700\nunit: Rs. per Equity Share', citations: [] },
      ],
    });
    expect(v).toMatchObject({ name: 'value', value: 'Price Range Rs. 665 to Rs. 700 per Equity Share → 700', own: '→ 700', cited: 'Price Range Rs. 665 to Rs. 700 per Equity Share' });
  });
  it('reads every date a text prints, once each', () => {
    expect(datesIn('Bid/Offer opens on Thursday, October 15, 2026 and closes on 19th October 2026')).toEqual([
      { iso: '2026-10-15', raw: 'October 15, 2026' },
      { iso: '2026-10-19', raw: '19th October 2026' },
    ]);
    expect(datesIn('15.10.2026, i.e. 2026-10-15')).toEqual([{ iso: '2026-10-15', raw: '15.10.2026' }]);
    expect(datesIn('Lot size 21 Equity shares; Fiscal 2026')).toEqual([]);
  });
  it('knows which fields it may look for and names periods as the prospectus does', () => {
    expect(findable({ unit: 'INR', status: 'missing' })).toBe(true);
    expect(findable({ unit: 'PCT', status: 'conflict' })).toBe(true);
    expect(findable({ unit: 'TABLE', status: 'missing' })).toBe(false);
    expect(findable({ unit: 'INR', status: 'validated' })).toBe(false);
    expect(periodWords('FY2024')).toBe('the fiscal year ended March 31, 2024 (Fiscal 2024, FY24)');
    expect(periodWords('3M2026-06')).toMatch(/^the 3 months ended June 30, 2026$/);
  });
});

describe('model connection settings', () => {
  it('names models and knows which take adaptive thinking and effort', () => {
    expect(modelName('claude-opus-5-5')).toBe('Claude Opus 5.5');
    expect(modelName('claude-fable-5-2')).toBe('Claude Fable 5.2');
    expect(modelName('bank-gateway-model')).toBe('bank-gateway-model');
    expect(supportsAdaptiveThinking('claude-opus-5-5')).toBe(true);
    expect(supportsAdaptiveThinking('claude-sonnet-4-5')).toBe(false);
    expect(supportsEffort('claude-opus-4-5')).toBe(true);
    expect(supportsEffort('bank-gateway-model')).toBe(false);
    expect(isAnthropicEndpoint('https://api.anthropic.com')).toBe(true);
    expect(isAnthropicEndpoint('https://llm-gateway.bank.internal')).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// Model calls, against the local stand-in for the Messages API
// ---------------------------------------------------------------------------------------------

describe('language model tasks on the reference case', () => {
  let api: MockApi;
  let result: CaseResult;
  let corpus: CaseCorpus;
  let call: (req: AiRequest) => ReturnType<typeof callClaude>;
  const last = () => api.requests[api.requests.length - 1];

  beforeAll(async () => {
    api = await startMockApi();
    const data = JSON.parse(fs.readFileSync('public/cases/tonbo/case.json', 'utf8')) as CaseData;
    result = runCase(data);
    const file = JSON.parse(fs.readFileSync('public/cases/tonbo/pages.json', 'utf8')) as PagesFile;
    corpus = new CaseCorpus(buildCorpus(file, result.docs, result.state.excludedDocIds), result.docs);
    call = (req) => callClaude({ baseUrl: api.url, model: 'claude-opus-5-5', apiKey: 'test-key' }, req);
  });
  afterAll(async () => {
    await api?.close();
  });

  const siblings = (f: FieldRecord) => Object.values(result.fields).filter((x) => x.fieldKey === f.fieldKey && x.id !== f.id);

  it('the searchable pages are public pages of documents still in the case', () => {
    expect(corpus.pages.length).toBeGreaterThan(500);
    for (const p of corpus.pages) expect(corpus.doc(p.docId)?.confidentiality).toBe('PUBLIC');
  });

  it('search gives other kinds of document a place next to the prospectus', () => {
    // The prospectus prints the price band as [●]; the exchange notice states it as a "price range".
    const { pages } = corpus.search('What is the price band?', 10);
    const types = new Set(pages.map((p) => corpus.doc(p.docId)?.docType));
    expect(types.size).toBeGreaterThanOrEqual(3);
    expect(pages.some((p) => p.text.includes('Price Range Rs. 665 to Rs. 700 per Equity Share'))).toBe(true);
    // a short document comes whole even when it is the last one in (here the exchange notice came
    // in on its second page when every place was taken, without the first page that states the range)
    for (const q of ['What is the price band of the offer?', 'Price band - cap price']) {
      const got = corpus.search(q, q.startsWith('What') ? 10 : 6).pages;
      expect(got.some((p) => p.text.includes('Price Range Rs. 665 to Rs. 700 per Equity Share'))).toBe(true);
      const byDoc = new Map<string, number>();
      for (const p of got) byDoc.set(p.docId, (byDoc.get(p.docId) ?? 0) + 1);
      for (const [docId, n] of byDoc) {
        const total = corpus.pages.filter((x) => x.docId === docId).length;
        if (total <= 3) expect(n).toBe(total);
      }
    }
    const anchor = corpus.search('Who are the anchor investors?', 10).pages;
    expect(anchor.some((p) => corpus.doc(p.docId)?.docType === 'ANCHOR_ALLOCATION')).toBe(true);
  });

  it('ask: a cited answer passes when every quote is on its page and every figure is in a quote', async () => {
    api.handle((req) => {
      const band = cite(req, 'Price Range Rs. 665 to Rs. 700 per Equity Share');
      const lot = cite(req, 'Lot size 21 Equity shares and in multiples thereof');
      const disc = cite(req, 'Discount Rs. 65 per Equity Share offered to Eligible Employees');
      if (!band || !lot || !disc) return { kind: 'reply', blocks: [{ text: 'The attached pages do not state this.' }] };
      return {
        kind: 'reply',
        thinking: 'The exchange notice states all three.',
        blocks: [
          { text: 'The price band is ₹665 to ₹700 per equity share', citations: [band] },
          { text: ', bids are in lots of 21 equity shares', citations: [lot] },
          { text: ', and eligible employees get a discount of ₹65 per share.', citations: [disc] },
        ],
      };
    });
    const deltas: string[] = [];
    const r = await askDocuments(corpus, 'What are the price band, the lot size and the employee discount?', call, { onText: (d) => deltas.push(d) });
    expect(r.sources).toHaveLength(3);
    expect(r.sources.every((s) => s.found && s.bbox !== null)).toBe(true);
    expect(r.figures.map((f) => f.figure)).toEqual(['665', '700', '21', '65']);
    expect(r.verified).toBe(true);
    expect(r.blocks.map((b) => b.refs)).toEqual([[1], [2], [3]]);
    expect(deltas.length).toBeGreaterThan(3);
    expect(deltas.join('')).toBe(r.blocks.map((b) => b.text).join(''));
    expect(r.model).toBe('claude-opus-5-5');
    expect(r.fallback).toBe(false);

    // What was sent: public pages as cited plain-text documents, the right options, the dummy key.
    const req = last();
    expect(req.headers.authorization).toBe('Bearer test-key'); // SDK 1.x sends the key as a bearer token
    expect(req.headers['anthropic-beta'] ?? '').not.toMatch(/fallback/); // not Anthropic's own API, so no fallback beta
    expect(req.body).toMatchObject({ model: 'claude-opus-5-5', max_tokens: 64000, stream: true, thinking: { type: 'adaptive' }, output_config: { effort: 'medium' }, system: ASK_SYSTEM });
    expect(req.body.fallbacks).toBeUndefined();
    const docs = req.body.messages[0].content.filter((c: { type: string }) => c.type === 'document');
    expect(docs).toHaveLength(10);
    for (const d of docs) {
      expect(d).toMatchObject({ source: { type: 'text', media_type: 'text/plain' }, citations: { enabled: true } });
      expect(d.title).toMatch(/^S\d+ .+, page \d+$/);
    }
    expect(requestPrompt(req)).toBe('What are the price band, the lot size and the employee discount?');
    const sent = JSON.stringify(req.body);
    for (const d of result.docs.filter((x) => x.confidentiality !== 'PUBLIC')) expect(sent).not.toContain(d.title.slice(0, 30));
  });

  it('ask: a quote that is not on the cited page fails the check', async () => {
    api.handle(() => ({ kind: 'reply', blocks: [{ text: 'The price band is ₹600 to ₹650 per equity share.', citations: [{ document_index: 0, cited_text: 'Price Range Rs. 600 to Rs. 650 per Equity Share', start_char_index: 0, end_char_index: 47 }] }] }));
    const r = await askDocuments(corpus, 'What is the price band?', call);
    expect(r.sources[0].found).toBe(false);
    expect(r.sources[0].bbox).toBeNull();
    expect(r.verified).toBe(false);
  });

  it('ask: a figure that no quote contains is flagged, and an uncited answer is not verified', async () => {
    const q = 'What are the price band, the lot size and the employee discount?';
    api.handle((req) => ({ kind: 'reply', blocks: [{ text: 'The price band is ₹665 to ₹700, about 81.3 times earnings.', citations: [cite(req, 'Price Range Rs. 665 to Rs. 700 per Equity Share')!] }] }));
    const r = await askDocuments(corpus, q, call);
    expect(r.sources[0].found).toBe(true);
    expect(r.figures.filter((f) => !f.found).map((f) => f.figure)).toEqual(['81.3']);
    expect(r.verified).toBe(false);

    api.handle(() => ({ kind: 'reply', blocks: [{ text: 'The price band is ₹665 to ₹700.' }] }));
    const r2 = await askDocuments(corpus, q, call);
    expect(r2.sources).toHaveLength(0);
    expect(r2.verified).toBe(false);
  });

  it('ask: a document date is never sent with the pages (an analyst may have typed it), so it supports no figure', async () => {
    const q = 'What is the price band of the offer?';
    let day = '';
    let date = '';
    let sent = '';
    let unsupportedWithoutIt: string[] = [];
    api.handle((req) => {
      const band = cite(req, 'Price Range Rs. 665 to Rs. 700 per Equity Share');
      if (!band) return { kind: 'reply', blocks: [{ text: 'The attached pages do not state this.' }] };
      // the exchange notice's version date is given when the file is added, not printed on the page: it is not sent
      const notice = result.docs.find((d) => d.docType === 'EXCHANGE_ISSUE_INFO' && d.versionDate)!;
      date = notice.versionDate!;
      day = String(Number(date.slice(8, 10)));
      sent = JSON.stringify(req.body);
      const text = `The exchange notice of ${day} October 2026 gives the price band as `;
      const labels = requestDocuments(req).map((d) => d.title.replace(/^(S\d+) .*(page \d+)$/, '$1 $2'));
      unsupportedWithoutIt = checkFigures(text, [q, band.cited_text, ...labels]).filter((f) => !f.found).map((f) => f.figure);
      return { kind: 'reply', blocks: [{ text }, { text: '₹665 to ₹700 per equity share', citations: [band] }, { text: '.' }] };
    });
    const r = await askDocuments(corpus, q, call);
    expect(date).not.toBe('');
    expect(sent).not.toContain(date);
    expect(unsupportedWithoutIt).toContain(day); // nothing on the pages or in the question supports it
    expect(r.figures.find((f) => f.figure === day)?.found).toBe(false);
    expect(r.verified).toBe(false);
  });

  it('find: a value named after a copied passage is read, and a range is never taken for one value', async () => {
    const f = { ...result.fields['issue.priceBandHigh'], status: 'missing', value: null, candidates: [], primary: null } as FieldRecord;
    let tail = ' → 700';
    api.handle((req) => {
      expect(requestPrompt(req)).toContain('If the page prints a range, give only the end that is asked for.');
      const c = cite(req, 'Price Range Rs. 665 to Rs. 700 per Equity Share');
      if (!c) return { kind: 'reply', blocks: [{ text: 'value: NOT FOUND\nunit: none\nwhere: -' }] };
      return { kind: 'reply', blocks: [{ text: 'value: ' }, { text: 'Price Range Rs. 665 to Rs. 700 per Equity Share', citations: [c] }, { text: `${tail}\nunit: Rs. per Equity Share\nwhere: exchange notice, upper end of the price range` }] };
    });
    const r = await findFieldValue(corpus, f, [], call);
    expect(r).toMatchObject({ found: true, value: 700, printed: '700', verified: true });

    tail = ''; // the passage alone does not say which end of the range is meant
    const r2 = await findFieldValue(corpus, f, [], call);
    expect(r2).toMatchObject({ found: true, value: null, verified: false });
    expect(r2.checks.filter((c) => !c.ok).map((c) => c.text)).toEqual(['The value line gives a range (665 to Rs. 700), not one value']);

    tail = ' → 665 to 700'; // nor does a range in the model's own words
    const r3 = await findFieldValue(corpus, f, [], call);
    expect(r3.value).toBeNull();
    expect(r3.verified).toBe(false);
  });

  it('find: a value line that gives two dates proposes neither', async () => {
    const f = result.fields['anchor.lockIn50End'];
    const DATE = /(January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}, 20\d\d/;
    api.handle((req) => {
      const c = cite(req, DATE)!;
      return { kind: 'reply', blocks: [{ text: 'value: ' }, { text: `${c.cited_text} or November 18, 2026`, citations: [c] }, { text: '\nunit: none\nwhere: -' }] };
    });
    const r = await findFieldValue(corpus, f, siblings(f), call);
    expect(r.value).toBeNull();
    expect(r.verified).toBe(false);
    expect(r.checks.find((c) => !c.ok)?.text).toMatch(/^The value line gives more than one date \(.+, November 18, 2026\), not one value$/);
  });

  it('find: a per-share value on the page is proposed with its checks passed', async () => {
    // the accounting ratios reader fills it; taken as missing here so that the search is tested
    const f = { ...result.fields['val.navPerShare@FY2024'], status: 'missing', value: null, candidates: [], primary: null } as FieldRecord;
    api.handle((req) => {
      expect(req.body.system).toBe(FIND_SYSTEM);
      expect(requestPrompt(req)).toContain('Net asset value per share, for the fiscal year ended March 31, 2024 (Fiscal 2024, FY24)');
      const c = cite(req, /Net Asset Value per equity share\* \(III\) = 94\.01 96\.57 85\.57 45\.77/) ?? cite(req, 'Net Asset Value per Equity Share (in ₹) 94.01 96.57 85.57 45.77');
      if (!c) return { kind: 'reply', blocks: [{ text: 'value: NOT FOUND\nunit: none\nwhere: not on the attached pages' }] };
      return { kind: 'reply', blocks: [{ text: 'value: ' }, { text: '45.77', citations: [c] }, { text: '\nunit: ₹ per share\nwhere: NAV per equity share, last column (Fiscal 2024)' }] };
    });
    const r = await findFieldValue(corpus, f, siblings(f), call);
    expect(r.found).toBe(true);
    expect(r.value).toBe(45.77);
    expect(r.checks.every((c) => c.ok)).toBe(true);
    expect(r.verified).toBe(true);
    expect(r.sources[0].found).toBe(true);
    expect([409, 433]).toContain(r.sources[0].page);
    expect(requestDocuments(last()).length).toBe(6);
  });

  it('find: a passage cited outside the value line counts, and the one with the value comes first', async () => {
    const f = { ...result.fields['val.navPerShare@FY2024'], status: 'missing', value: null, candidates: [], primary: null } as FieldRecord;
    const row = (req: MockRequest) => cite(req, /Net Asset Value per equity share\* \(III\) = 94\.01 96\.57 85\.57 45\.77/) ?? cite(req, 'Net Asset Value per Equity Share (in ₹) 94.01 96.57 85.57 45.77')!;
    const label = (req: MockRequest) => cite(req, /Net Asset Value per equity share\* \(III\)/) ?? cite(req, 'Net Asset Value per Equity Share (in ₹)')!;
    const texts = (r: { checks: { text: string }[] }) => r.checks.map((c) => c.text);

    // the form seen from Claude Opus 5.5 in the round E live check: the citation on the "where" line
    api.handle((req) => ({ kind: 'reply', blocks: [{ text: 'value: 45.77\nunit: ₹ per share\nwhere: the NAV per share row, last column: ' }, { text: row(req).cited_text, citations: [row(req)] }] }));
    const where = await findFieldValue(corpus, f, siblings(f), call);
    expect(where).toMatchObject({ found: true, value: 45.77, verified: true });
    expect(texts(where)).toContain('The value line cites no passage; the rest of the answer cites a passage');
    expect(texts(where)).toContain('The figure 45.77 is in a passage the answer cites outside the value line');
    expect([409, 433]).toContain(where.sources[0].page);

    // the value line cites a passage without the value and the "where" line one with it: the latter is the source
    api.handle((req) => ({ kind: 'reply', blocks: [{ text: 'value: ' }, { text: '45.77', citations: [label(req)] }, { text: '\nunit: ₹ per share\nwhere: ' }, { text: row(req).cited_text, citations: [row(req)] }] }));
    const both = await findFieldValue(corpus, f, siblings(f), call);
    expect(both.verified).toBe(true);
    expect(texts(both)[0]).toBe('The value line cites a passage; the rest of the answer cites 1 more');
    expect(both.sources.map((s) => s.n)).toEqual([1, 2]);
    expect(both.sources[0].quote).toContain('45.77');
    expect(both.sources[1].quote).not.toContain('45.77');

    // nothing cited anywhere: the value cannot be traced
    api.handle(() => ({ kind: 'reply', blocks: [{ text: 'value: 45.77\nunit: ₹ per share\nwhere: NAV per share, Fiscal 2024' }] }));
    const none = await findFieldValue(corpus, f, siblings(f), call);
    expect(none.verified).toBe(false);
    expect(none.checks[0]).toEqual({ ok: false, text: 'The answer cites no passage, so the value cannot be traced to a page' });
  });

  it('find: an amount is converted with the scale the page states, and a wrong scale is caught', async () => {
    const f = result.fields['fin.totalBorrowings@FY2025'];
    const passage = 'Current Borrowings 1,297.16 1,160.64 781.35 810.86';
    let unit = '₹ million';
    api.handle((req) => {
      const c = cite(req, passage);
      if (!c) return { kind: 'reply', blocks: [{ text: 'value: NOT FOUND\nunit: none\nwhere: -' }] };
      return { kind: 'reply', blocks: [{ text: 'value: ' }, { text: '781.35', citations: [c] }, { text: `\nunit: ${unit}\nwhere: borrowings as at March 31, 2025` }] };
    });
    const r = await findFieldValue(corpus, f, siblings(f), call);
    expect(r.verified).toBe(true);
    expect(r.value).toBe(781_350_000);
    expect(r.printed).toBe('781.35');
    expect(r.scale).toBe(1e6);

    unit = '₹ crore'; // the cited page states amounts in ₹ million only
    const page = corpus.page(r.sources[0].docId, r.sources[0].page)!;
    expect(/crore/i.test(page.text)).toBe(false);
    const wrong = await findFieldValue(corpus, f, siblings(f), call);
    expect(wrong.verified).toBe(false);
    expect(wrong.checks.find((c) => !c.ok)?.text).toMatch(/does not mention it/);
  });

  it('find: a quote not on the page, a figure not in the quote, and NOT FOUND are never offered', async () => {
    const f = { ...result.fields['val.navPerShare@FY2025'], status: 'missing', value: null, candidates: [], primary: null } as FieldRecord;
    api.handle(() => ({ kind: 'reply', blocks: [{ text: 'value: ' }, { text: '85.57', citations: [{ document_index: 0, cited_text: 'NAV per share for Fiscal 2025 was 85.57', start_char_index: 5, end_char_index: 44 }] }, { text: '\nunit: ₹\nwhere: -' }] }));
    const notOnPage = await findFieldValue(corpus, f, siblings(f), call);
    expect(notOnPage.found).toBe(true);
    expect(notOnPage.verified).toBe(false);
    expect(notOnPage.checks.some((c) => !c.ok && /not found on/.test(c.text))).toBe(true);

    api.handle((req) => ({ kind: 'reply', blocks: [{ text: 'value: ' }, { text: '88.10', citations: [cite(req, /Net Asset Value per equity share\* \(III\) = 94\.01 96\.57 85\.57 45\.77/) ?? cite(req, /Net Asset Value per Equity Share \(in ₹\)[^\n]*/)!] }, { text: '\nunit: ₹\nwhere: -' }] }));
    const wrongFigure = await findFieldValue(corpus, f, siblings(f), call);
    expect(wrongFigure.verified).toBe(false);
    expect(wrongFigure.checks.find((c) => !c.ok)?.text).toBe('The figure 88.10 is not in the quoted passage');

    api.handle(() => ({ kind: 'reply', blocks: [{ text: 'value: NOT FOUND\nunit: none\nwhere: the attached pages do not state it' }] }));
    const none = await findFieldValue(corpus, f, siblings(f), call);
    expect(none).toMatchObject({ found: false, value: null, verified: false, sources: [] });
    expect(none.answer.where).toBe('the attached pages do not state it');
  });

  it('find: a date must be printed in the quoted passage', async () => {
    const f = result.fields['anchor.lockIn50End'];
    const DATE = /(January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}, 20\d\d/;
    let answer = '';
    api.handle((req) => {
      const c = cite(req, DATE)!;
      answer = c.cited_text;
      return { kind: 'reply', blocks: [{ text: 'value: ' }, { text: answer, citations: [c] }, { text: '\nunit: none\nwhere: -' }] };
    });
    const ok = await findFieldValue(corpus, f, siblings(f), call);
    expect(ok.value).toBe(parseDate(answer));
    expect(ok.verified).toBe(true);

    api.handle((req) => ({ kind: 'reply', blocks: [{ text: 'value: ' }, { text: 'November 18, 2026', citations: [cite(req, DATE)!] }, { text: '\nunit: none\nwhere: -' }] }));
    const bad = await findFieldValue(corpus, f, siblings(f), call);
    expect(bad.verified).toBe(false);
    expect(bad.checks.find((c) => !c.ok)?.text).toBe('The date November 18, 2026 is not in the quoted passage');
  });

  it('draft: only public sections are drafted, from their facts, and every figure is checked', async () => {
    const idx = new AccessIndex(result);
    for (const s of result.note.sections) expect(draftAllowed(s, idx)).toBe(!NO_AI_DRAFT.has(s.id) && sectionLevel(s, idx) === 'PUBLIC');
    const allowed = result.note.sections.filter((s) => draftAllowed(s, idx)).map((s) => s.id);
    expect(allowed).toEqual(expect.arrayContaining(['issue', 'financials', 'valuation', 'anchor']));
    for (const id of ['summary', 'policy', 'exceptions', 'recommendation', 'sources']) expect(allowed).not.toContain(id);

    const s = result.note.sections.find((x) => x.id === 'issue')!;
    const input = draftInput(s);
    let text = 'The offer is an offer for sale of 1,21,74,046 equity shares at a price band of ₹665.00 to ₹700.00, or ₹809.48 cr to ₹852.09 cr, so the company receives none of the proceeds.';
    api.handle(() => ({ kind: 'reply', blocks: [{ text }] }));
    const r = await draftNarrative(input, call);
    expect(r.verified).toBe(true);
    expect(r.figures).toHaveLength(5);
    const req = last();
    expect(req.body.system).toBe(DRAFT_SYSTEM);
    expect(req.body.messages[0].content).toHaveLength(1);
    expect(req.body.messages[0].content[0].type).toBe('text');
    expect(requestPrompt(req)).toContain('Verified facts:\n- RHP date: 10 Oct 2026');

    text = 'The offer of ₹860.00 cr is entirely an offer for sale.';
    const loose = await draftNarrative(input, call);
    expect(loose.verified).toBe(false);
    expect(loose.figures).toEqual([{ figure: '860.00', found: false }]);
    expect(checkFigures(loose.text, draftSupport(input))).toEqual(loose.figures);
  });

  it('draft: text a person wrote is never sent to the model', () => {
    const base = result.note.sections.find((x) => x.id === 'issue')!;
    expect(draftInput(base).current).not.toBe('');
    const edited: NoteSection = { ...base, narrative: [{ label: 'analyst-input', text: 'Our desk proposes ₹50 cr.', refs: [], citations: [], status: 'edited by A. Analyst' }] };
    expect(draftInput(edited).current).toBe('');
    expect(draftSupport(draftInput(edited)).join(' ')).not.toContain('proposes');
  });

  it('a server-side fallback is reported with the model that wrote the reply', async () => {
    api.handle(() => ({ kind: 'reply', fallbackTo: 'claude-opus-5', blocks: [{ text: 'OK' }] }));
    const r = await call({ system: 'test', content: [{ type: 'text', text: 'hello' }] });
    expect(r).toMatchObject({ text: 'OK', fallback: true, model: 'claude-opus-5', requestedModel: 'claude-opus-5-5' });
  });

  it('models without adaptive thinking or effort are called without those options', async () => {
    api.handle(() => ({ kind: 'reply', blocks: [{ text: 'OK' }] }));
    await callClaude({ baseUrl: `${api.url}/`, model: 'bank-gateway-model', apiKey: 'test-key' }, { system: 'test', content: [{ type: 'text', text: 'hello' }] });
    expect(last().body.model).toBe('bank-gateway-model');
    expect(last().body.thinking).toBeUndefined();
    expect(last().body.output_config).toBeUndefined();
  });

  it('errors come back as plain messages an analyst can act on', async () => {
    const run = async () => {
      try {
        await call({ system: 'test', content: [{ type: 'text', text: 'hello' }] });
        return null;
      } catch (e) {
        return e as AiError;
      }
    };
    api.handle(() => ({ kind: 'reply', stopReason: 'refusal', stopDetails: { type: 'refusal', category: 'general_harms', explanation: 'Declined.' }, blocks: [] }));
    expect(await run()).toMatchObject({ kind: 'refused', message: 'The model declined this request (general harms). Declined.' });
    api.handle(() => ({ kind: 'reply', stopReason: 'max_tokens', blocks: [{ text: 'cut' }] }));
    expect((await run())?.kind).toBe('truncated');
    api.handle(() => ({ kind: 'error', status: 401, type: 'authentication_error', message: 'invalid x-api-key' }));
    expect(await run()).toMatchObject({ kind: 'auth', status: 401 });
    api.handle(() => ({ kind: 'error', status: 404, type: 'not_found_error', message: 'model: claude-opus-5-5' }));
    expect((await run())?.kind).toBe('not-found');
    api.handle(() => ({ kind: 'error', status: 400, type: 'invalid_request_error', message: 'prompt is too long' }));
    expect(await run()).toMatchObject({ kind: 'bad-request', message: 'The request was refused: prompt is too long' });

    await expect(callClaude({ baseUrl: api.url, model: 'claude-opus-5-5', apiKey: ' ' }, { system: 's', content: [] })).rejects.toMatchObject({ kind: 'no-key' });

    api.handle(() => new Promise((ok) => setTimeout(() => ok({ kind: 'reply', blocks: [{ text: 'late' }] }), 1500)));
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 100);
    await expect(call({ system: 'test', content: [{ type: 'text', text: 'hello' }], signal: ctl.signal })).rejects.toMatchObject({ kind: 'aborted' });
  });
});

// The pages the AI lookup sends for one field: several searches merged by reciprocal rank fusion
// (src/engine/ai/search.ts fuseRanks, src/engine/ai/tasks.ts findPages). No model is called.

import { describe, expect, it } from 'vitest';
import { PAGES_FORMAT, type PagesFile, buildCorpus } from '../src/engine/ai/corpus';
import { type Hit, fuseRanks } from '../src/engine/ai/search';
import { CaseCorpus, familyWords, findPages, periodWords } from '../src/engine/ai/tasks';
import { FIELDS, FIELD_MAP } from '../src/engine/catalog/fields';
import type { FieldRecord, SourceDocument } from '../src/engine/types';

const hits = (...ids: number[]): Hit[] => ids.map((i, r) => ({ i, score: 100 - r }));

describe('reciprocal rank fusion', () => {
  it('puts first the page that several rankings place well', () => {
    // page 7 is second in both rankings; each ranking has a different first page
    expect(fuseRanks([hits(1, 7, 3), hits(2, 7, 4)]).map((h) => h.i)).toEqual([7, 1, 2, 3, 4]);
  });

  it('uses the places only, never the raw scores', () => {
    const a: Hit[] = [{ i: 1, score: 9000 }, { i: 2, score: 1 }];
    const b: Hit[] = [{ i: 2, score: 0.2 }, { i: 1, score: 0.1 }];
    const out = fuseRanks([a, b]);
    expect(out[0].score).toBeCloseTo(1 / 61 + 1 / 62, 12);
    expect(out[1].score).toBeCloseTo(1 / 61 + 1 / 62, 12);
    expect(out.map((h) => h.i)).toEqual([1, 2]); // a tie keeps page order
  });

  it('counts a weighted ranking more', () => {
    expect(fuseRanks([hits(1, 2), hits(2, 1)], [1, 2]).map((h) => h.i)).toEqual([2, 1]);
    expect(fuseRanks([hits(1, 2), hits(2, 1)], [2, 1]).map((h) => h.i)).toEqual([1, 2]);
  });

  it('keeps a page that only one ranking lists, and handles no rankings', () => {
    expect(fuseRanks([hits(5), hits(6, 8)]).map((h) => h.i)).toEqual([5, 6, 8]);
    expect(fuseRanks([])).toEqual([]);
    expect(fuseRanks([[], hits(3)]).map((h) => h.i)).toEqual([3]);
  });
});

describe('the table a value is printed in', () => {
  it('gives a statement field its statement: the name and the line names', () => {
    const pl = familyWords('fin.pat')!;
    expect(pl).toContain('statement of profit and loss');
    expect(pl).toContain('Revenue from operations');
    expect(pl).toContain('Diluted EPS');
    expect(pl).not.toContain('Total assets');
    const bs = familyWords('fin.totalAssets')!;
    expect(bs).toContain('statement of assets and liabilities balance sheet');
    expect(bs).toContain('Inventories');
    expect(bs).not.toContain('Revenue from operations');
    expect(familyWords('fin.cfo')).toContain('statement of cash flows');
    expect(familyWords('fin.inventories')).toBe(bs);
  });

  it('puts every financial field in exactly one statement', () => {
    const fin = FIELDS.filter((d) => d.group === 'financial');
    expect(fin.length).toBeGreaterThan(30);
    for (const d of fin) expect(familyWords(d.key), d.key).toMatch(/^statement of /);
    expect(new Set(fin.map((d) => familyWords(d.key))).size).toBe(3);
  });

  it('gives indicators and valuation values the labels of their group, and other fields none', () => {
    expect(familyWords('kpi.roce')).toContain('EBITDA margin (reported)');
    expect(familyWords('val.peAtCap')).toContain('Net asset value per share');
    for (const k of ['issue.priceBandHigh', 'cap.preIssueShares', 'anchor.amount', 'issuer.name', 'no.such.field']) expect(familyWords(k), k).toBeNull();
  });
});

describe('pages sent for a field', () => {
  const doc = (docId: string): SourceDocument => ({ docId, confidentiality: 'PUBLIC', title: docId, docType: 'RHP', versionLabel: 'v1', hierarchyRank: 1 }) as SourceDocument;
  const field = (key: string, period: string | null) => {
    const def = FIELD_MAP[key];
    return { id: period ? `${key}@${period}` : key, fieldKey: key, label: def.label, group: def.group, period, value: null, unit: def.unit, status: 'missing', candidates: [] } as unknown as FieldRecord;
  };
  // The balance sheet prints its period as a column date; the discussion pages use the words of
  // the question ("total assets", "fiscal year ended March 31, 2026") many times over.
  const balanceSheet = [
    'RESTATED CONSOLIDATED STATEMENT OF ASSETS AND LIABILITIES',
    'Rupees in lakhs',
    'Particulars 31-03-2026 31-03-2025 31-03-2024',
    'Property, plant and equipment 11,711.45 2,964.54 2,059.05',
    'Capital work-in-progress 310.20 95.11 12.00',
    'Inventories 5,506.27 4,100.10 3,300.25',
    'Trade receivables 2,783.54 2,100.00 1,900.75',
    'Cash and cash equivalents 567.91 410.22 350.10',
    'Total current assets 9,900.12 7,410.50 6,100.40',
    'Total assets 27,688.62 15,010.11 12,400.90',
    'Equity share capital 2,285.55 2,285.55 1,142.77',
    'Other equity 10,489.00 8,100.00 6,300.00',
    'Total equity 12,774.55 10,385.55 7,442.77',
    'Borrowings 5,123.21 2,000.00 1,800.00',
    'Trade payables 1,900.00 1,500.00 1,400.00',
    'Total non-current liabilities 6,000.00 2,500.00 2,300.00',
    'Total current liabilities 8,914.07 2,124.56 2,658.13',
    'Total equity and liabilities 27,688.62 15,010.11 12,400.90',
  ].join('\n');
  const talk = (n: number) =>
    `Discussion ${n}: for the fiscal year ended March 31, 2026 (Fiscal 2026) our total assets grew, and total assets turnover for the fiscal year ended March 31, 2026 improved over Fiscal 2025. Total assets are discussed further for the fiscal year ended March 31, 2026 in FY26 terms.`;
  const business = (n: number) => `Our Company manufactures rubber compounds at two plants in India; part ${n} of our business describes customers, suppliers and employees.`;
  const texts = [business(1), business(2), ...[1, 2, 3, 4, 5, 6, 7, 8].map(talk), balanceSheet, business(3), business(4), business(5)];
  const docs = [doc('rhp')];
  const file: PagesFile = { format: PAGES_FORMAT, docs: { rhp: texts.map((t, i) => ({ p: i + 1, t, b: null })) } };
  const corpus = new CaseCorpus(buildCorpus(file, docs), docs);
  const sheetPage = texts.indexOf(balanceSheet) + 1;

  it('finds the statement page that a single search for the field and its period misses', () => {
    const f = field('fin.totalAssets', 'FY2026');
    const single = corpus.search(`${f.label}  ${periodWords(f.period)}`, 6).pages.map((p) => p.page);
    expect(single).not.toContain(sheetPage);
    const sent = findPages(corpus, f, [], 6);
    expect(sent.pages.map((p) => p.page)).toContain(sheetPage);
    expect(sent.pages.length).toBeLessThanOrEqual(6);
    // the hits name the same pages, in the same order
    expect(sent.hits.map((h) => h.page)).toEqual(sent.pages.map((p) => p.page));
  });

  it('finds it for the other lines of the same statement', () => {
    for (const key of ['fin.inventories', 'fin.cash', 'fin.totalEquity', 'fin.tradeReceivables']) expect(findPages(corpus, field(key, 'FY2026'), [], 6).pages.map((p) => p.page), key).toContain(sheetPage);
  });

  it('still puts first a page where the same field was read for another period', () => {
    const f = field('fin.totalAssets', 'FY2026');
    const sibling = { candidates: [{ citation: { docId: 'rhp', page: 2 } }] } as unknown as FieldRecord;
    const sent = findPages(corpus, f, [sibling], 6);
    expect(sent.pages[0].page).toBe(2);
    expect(sent.pages.map((p) => p.page)).toContain(sheetPage);
  });

  it('sends the same pages every time for the same field', () => {
    const f = field('fin.totalAssets', 'FY2026');
    expect(findPages(corpus, f, [], 6).pages.map((p) => p.page)).toEqual(findPages(corpus, f, [], 6).pages.map((p) => p.page));
  });

  it('searches on the field alone for a value that is not in a table of its kind', () => {
    // cover-page style values: the result is what a plain search for the field gives
    const cover = ['Price Band: ₹163 to ₹172 per Equity Share of face value ₹10 each. Minimum bid lot 87 Equity Shares.', business(1), business(2), 'The Offer: fresh issue and offer for sale. Bid/Offer opens on December 1, 2026.'];
    const f2: PagesFile = { format: PAGES_FORMAT, docs: { rhp: cover.map((t, i) => ({ p: i + 1, t, b: null })) } };
    const c2 = new CaseCorpus(buildCorpus(f2, docs), docs);
    const f = field('issue.priceBandHigh', null);
    expect(findPages(c2, f, [], 2).pages[0].page).toBe(1);
    expect(findPages(c2, f, [], 2).pages.map((p) => p.page)).toEqual(c2.search(`${f.label} ${FIELD_MAP[f.fieldKey].description ?? ''}`, 2).pages.map((p) => p.page));
  });
});

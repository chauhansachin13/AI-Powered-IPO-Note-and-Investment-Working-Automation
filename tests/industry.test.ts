// The issuer's industry in the bank's classification (WP5): the industry report an offer document
// names, and the match of the documents' industry to the bank's own industry book. Every title,
// sentence and book industry here is made up.

import { describe, expect, it } from 'vitest';
import { newContext } from '../src/engine/extract/common';
import { extractRhp } from '../src/engine/extract/rhp';
import { deriveIndustry, industryWords, INDUSTRY_CONFIDENCE } from '../src/engine/resolve/industry';
import { sectorMentions, sectorsIn } from '../src/engine/catalog/sectors';
import { resolveFields } from '../src/engine/resolve/reconcile';
import { DEFAULT_PARAMS } from '../src/engine/params';
import { confirmedIndustry } from '../src/cli/buildCase';
import { valueKey } from '../src/engine/util/hash';
import type { Candidate, FieldValue, Line, ParsedDocument, ParsedPage, SourceDocument, TableValue } from '../src/engine/types';

function line(y: number, text: string): Line {
  return { y, x0: 60, x1: 60 + text.length * 5, h: 9, text, cells: [{ text, x0: 60, x1: 60 + text.length * 5, y, h: 9 }] };
}

function page(pageNo: number, section: string, ...texts: string[]): ParsedPage {
  const lines = texts.map((t, i) => line(740 - i * 14, t));
  return { pageNo, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section };
}

function offerDocument(pages: ParsedPage[]) {
  const doc: SourceDocument = {
    docId: 'rhp', fileName: 'rhp.pdf', docType: 'RHP', title: 'RHP', versionLabel: '', versionDate: null, sourceOwner: '', confidentiality: 'PUBLIC', checksumSha256: '', sizeBytes: 0,
    mediaType: 'application/pdf', ingestedAt: '2026-10-14T10:00:00+05:30', ingestedBy: 'u', pageCount: pages.length, ocrPages: [], hierarchyRank: 1,
  };
  const parsed: ParsedDocument = { docId: 'rhp', pages, printedPageIndex: {}, sections: [], warnings: [] };
  return newContext(doc, parsed);
}

describe('the industry report an offer document draws on', () => {
  it('reads the title cited most often that names an industry or a market, across a line break', () => {
    const ctx = offerDocument([
      page(4, 'DEFINITIONS AND ABBREVIATIONS', 'Kestrel Report    Industry report titled “Independent Market Report on Hydraulic Presses', 'and Machine Tools in India” dated August 2026, prepared by Kestrel Advisory'),
      page(5, 'DEFINITIONS AND ABBREVIATIONS', 'Plant Report    Report titled “Technical Report on the Expansion of the Pune Plant” dated May 2026'),
      page(19, 'CERTAIN CONVENTIONS', 'derived from the report titled, “Independent Market Report on Hydraulic Presses and Machine Tools in India”', 'see the chapter titled “Industry Overview” on page 120'),
      page(31, 'RISK FACTORS', 'We have relied on the report titled ‘Independent Market Report on Hydraulic Presses & Machine Tools in India’'),
    ]);
    extractRhp(ctx);
    const got = ctx.out.filter((c) => c.fieldKey === 'issuer.industryReport');
    expect(got).toHaveLength(1);
    expect(got[0].value).toBe('Independent Market Report on Hydraulic Presses and Machine Tools in India');
    expect(got[0].citation.page).toBe(4);
    expect(got[0].notes).toContain('Cited 3 times in the document as the source of its industry and market data');
  });

  it('reads nothing from a document that names no industry report, and no longer classifies the business by itself', () => {
    const ctx = offerDocument([
      page(4, 'DEFINITIONS AND ABBREVIATIONS', 'Plant Report    Report titled “Technical Report on the Expansion of the Pune Plant” dated May 2026'),
      page(90, 'OUR BUSINESS', 'We are a manufacturer of hydraulic presses and machine tools for the automotive industry.'),
    ]);
    extractRhp(ctx);
    expect(ctx.out.filter((c) => c.fieldKey === 'issuer.industryReport')).toEqual([]);
    expect(ctx.out.filter((c) => c.fieldKey === 'issuer.industry')).toEqual([]);
  });
});

describe('the industry in the words of a report title', () => {
  it.each([
    ['Independent Market Report on Hydraulic Presses and Machine Tools in India', 'Hydraulic Presses and Machine Tools'],
    ['Report on Indian Salt Mining Industry', 'Salt Mining'],
    ['Industry Report Pet Food and Grooming Products Market in India', 'Pet Food and Grooming Products'],
    ['Cold Storage Market Industry Report', 'Cold Storage'],
    ['Assessment of Global and Indian Marine Engines Industry', 'Marine Engines'],
    ['Northwind Insights – Industry chapter on valves, pumps and fittings', 'Valves, pumps and fittings'],
  ])('%s', (title, words) => expect(industryWords(title)).toBe(words));
});

describe('sectors named in a text', () => {
  it('reads "&" as "and", orders sectors by where they are first named, and prefers the longer name at one place', () => {
    expect(sectorsIn('Kitchen Appliances & Electric Motors').map((h) => h.sector.id)).toEqual(['consumer', 'capitalGoods']);
    expect(sectorsIn('an engineering, procurement and construction company')[0].sector.id).toBe('construction');
    expect(sectorsIn('Metals and mining').map((h) => h.sector.id)).toEqual(['metalsMining']);
    expect(sectorsIn('Metal Packaging').map((h) => h.sector.id)).toEqual(['packaging']);
  });

  it('takes a sector word right before another sector\'s word as qualifying it: the last word names the thing', () => {
    expect(sectorsIn('Core banking software for cooperative lenders').map((h) => h.sector.id)).toEqual(['it', 'financial']);
    expect(sectorsIn('banking software').map((h) => h.sector.id)).toEqual(['it']);
    expect(sectorsIn('Textile Machinery').map((h) => h.sector.id)).toEqual(['capitalGoods']);
    expect(sectorsIn('pharma packaging').map((h) => h.sector.id)).toEqual(['packaging']);
    // words joined by "and" are two things
    expect(sectorsIn('Kitchen Appliances & Electric Motors').map((h) => h.sector.id)).toEqual(['consumer', 'capitalGoods']);
  });

  it('takes the sector word before the generic head word "engineering" as naming the thing; equipment makers are capital goods, defence equipment is defence', () => {
    const ids = (hs: { sector: { id: string } }[]) => hs.map((h) => h.sector.id);
    const m = sectorMentions('Indian Defence Equipment Manufacturing Industry');
    expect([ids(m.main), ids(m.minor)]).toEqual([['defence', 'capitalGoods'], []]);
    // equipment makers are capital goods: the sector word before "equipment" only qualifies it
    const c = sectorMentions('Construction Equipment Manufacturing in India');
    expect([ids(c.main), ids(c.minor)]).toEqual([['capitalGoods'], ['construction']]);
    expect(ids(sectorsIn('Aerospace engineering'))).toEqual(['defence']);
    expect(ids(sectorsIn('software engineering services'))).toEqual(['it']);
    // a word that only qualifies another is kept apart, not lost
    expect(ids(sectorMentions('banking software').minor)).toEqual(['financial']);
  });

  it('reads plastic films as packaging, and films as media only where they are motion pictures', () => {
    expect(sectorsIn('Report on BOPP films and flexible packaging').map((h) => h.sector.id)).toEqual(['packaging']);
    expect(sectorsIn('manufacturer of polyester films').map((h) => h.sector.id)).toEqual(['packaging']);
    expect(sectorsIn('producer of feature films and music').map((h) => h.sector.id)).toEqual(['media']);
  });
});

// ---------------------------------------------------------------------------------------------

const BOOK = ['Defence Systems', 'Lending and Insurance', 'Industrial Machinery', 'Speciality Chemicals', 'Consumer Durables'];

function cand(fieldKey: string, value: FieldValue, o: Partial<Candidate> & { docId?: string; page?: number | null } = {}): Candidate {
  const docId = o.docId ?? 'rhp';
  return {
    id: `${docId}/${fieldKey}/0`,
    fieldKey,
    period: null,
    value,
    unit: o.unit ?? 'TEXT',
    rawText: typeof value === 'string' ? value : '',
    citation: { docId, fileName: `${docId}.pdf`, docType: docId === 'xls' ? 'EXPOSURE_SUMMARY' : 'RHP', page: o.page === undefined ? 7 : o.page, excerpt: typeof value === 'string' ? value : '' },
    confidence: o.confidence ?? 0.9,
    method: o.method ?? 'pattern',
    hierarchyRank: o.hierarchyRank ?? 1,
    ...(o.notes ? { notes: o.notes } : {}),
  };
}

const book = (names = BOOK): Candidate => cand('exp.industryBook', { columns: ['Industry', 'Amount'], rows: names.map((n, i) => [n, (i + 1) * 1000]) } as TableValue, { docId: 'xls', unit: 'TABLE', page: null, hierarchyRank: 4 });
const industry = (cs: Candidate[]) => cs.filter((c) => c.fieldKey === 'issuer.industry');

describe('matching the documents\' industry to the bank\'s industry book', () => {
  it('proposes the book industry of the sector the documents name, as a low-confidence value citing its page', () => {
    const out = deriveIndustry([cand('issuer.industryReport', 'Independent Market Report on Hydraulic Presses and Machine Tools in India', { page: 4 }), book()]);
    const [c] = industry(out);
    expect(c).toMatchObject({ id: 'rhp/issuer.industry/book', value: 'Industrial Machinery', confidence: INDUSTRY_CONFIDENCE, method: 'derived-in-source', derivedFrom: ['issuer.industryReport', 'exp.industryBook'] });
    expect(INDUSTRY_CONFIDENCE).toBeLessThan(0.75);
    expect(c.citation.page).toBe(4);
    expect(c.notes![0]).toMatch(/^Matched to "Industrial Machinery" in the bank's industry book \(capital goods\): the offer document names "Hydraulic", "Machine Tools" in the title of the industry report the offer document draws on \(page 4\)\. A person confirms the classification; until then a policy check that uses it says it rests on an unconfirmed value\.$/);
  });

  it('weighs the report title above the description of the business, and the sector named first on a tie', () => {
    const title = cand('issuer.industryReport', 'Industry Report on Kitchen Appliances and Electric Motors');
    const biz = cand('issuer.business', 'We are a manufacturer of electric motors and kitchen appliances.', { page: 90 });
    const [c] = industry(deriveIndustry([title, biz, book()]));
    expect(c.value).toBe('Consumer Durables');
    expect(c.notes![0]).toContain(`The book's "Industrial Machinery" (for "Electric Motors") may also apply.`);
    const [d] = industry(deriveIndustry([cand('issuer.industryReport', 'Industry Report on Speciality Polymers'), cand('issuer.business', 'We are a lender to small businesses.'), book()]));
    expect(d.value).toBe('Speciality Chemicals');
  });

  it("keeps an exchange's own classification as a reading of its own, beside the match from the offer document", () => {
    const stated = cand('issuer.industry', 'Defence', { docId: 'nse', page: null, hierarchyRank: 2 });
    const out = deriveIndustry([stated, cand('issuer.industryReport', 'Industry Report on Naval Radars'), book()]);
    expect(industry(out).map((c) => [c.id, c.value])).toEqual([
      ['nse/issuer.industry/0', 'Defence'],
      ['rhp/issuer.industry/book', 'Defence Systems'],
    ]);
  });

  it("proposes the title's own words when its sector is not in the book, and says no existing investment is found", () => {
    const [c] = industry(deriveIndustry([cand('issuer.industryReport', 'Report on Indian Salt Mining Industry', { page: 9 }), book()]));
    expect(c.value).toBe('Salt Mining');
    expect(c.notes![0]).toBe("The industry named in the title of the industry report the offer document draws on (page 9). Its sector (metals and mining) is not one of the industries in the bank's book, so no existing investment is found for it. A person confirms the classification with Mid Office.");
  });

  it('proposes nothing from a description alone whose sector is not in the book', () => {
    expect(industry(deriveIndustry([cand('issuer.business', 'We operate hotels and resorts.'), book()]))).toEqual([]);
  });

  it('narrows several book industries of one sector by their own words, and leaves a real choice to a person', () => {
    const rows = ['Machine Tools', 'Industrial Machinery', 'Defence Systems'];
    expect(industry(deriveIndustry([cand('issuer.industryReport', 'Industry Report on Machine Tools'), book(rows)])).map((c) => c.value)).toEqual(['Machine Tools']);
    const both = industry(deriveIndustry([cand('issuer.industryReport', 'Industry Report on Forgings and Castings'), book(['Engineering Goods', 'Industrial Machinery'])]));
    expect(both.map((c) => [c.id, c.value])).toEqual([
      ['rhp/issuer.industry/book-0', 'Engineering Goods'],
      ['rhp/issuer.industry/book-1', 'Industrial Machinery'],
    ]);
    expect(both[0].notes![0]).toContain('More than one industry of the book fits: a person chooses.');
  });

  it('proposes defence for defence equipment, and names the book industry of another sector the words name or qualify', () => {
    const [c] = industry(deriveIndustry([cand('issuer.industryReport', 'Industry Report on Defence Equipment Manufacturing'), book()]));
    expect(c.value).toBe('Defence Systems');
    expect(c.notes![0]).toContain(`The book's "Industrial Machinery" (for "Equipment Manufacturing") may also apply.`);
    const [d] = industry(deriveIndustry([cand('issuer.industryReport', 'Industry Report on Core Banking Software'), book()]));
    expect(d.notes![0]).toContain(`The book's "Lending and Insurance" (for "Banking") may also apply.`);
  });

  it('names the book industries of the same sector that the words of the offer document left out', () => {
    const [c, ...more] = industry(deriveIndustry([cand('issuer.industryReport', 'Industry Report on Packaged Consumer Products'), book(['Consumer Durables', 'FMCG', 'Defence Systems'])]));
    expect(more).toEqual([]);
    expect(c.value).toBe('Consumer Durables');
    expect(c.notes![0]).toContain(`The book's "FMCG" is in the same sector; the words of the offer document are closer to the one proposed.`);
  });

  it("replaces the engine's earlier classifications, uses only readings that can be used at the appraisal date, and gives the same proposal on every run", () => {
    const old = cand('issuer.industry', 'Machines', { method: 'derived-in-source' });
    const input = [old, cand('issuer.industryReport', 'Industry Report on Machine Tools'), cand('issuer.industryReport', 'Industry Report on Defence Radars', { docId: 'later-rhp' }), book()];
    const usable = (c: Candidate) => c.citation.docId !== 'later-rhp';
    const a = deriveIndustry(input, usable);
    expect(industry(a).map((c) => c.value)).toEqual(['Industrial Machinery']);
    expect(deriveIndustry(input, usable)).toEqual(a);
    expect(input).toHaveLength(4);
    // with no usable book, the offer document's own words are proposed
    expect(industry(deriveIndustry(input, (c) => usable(c) && c.citation.docId !== 'xls')).map((c) => c.value)).toEqual(['Machine Tools']);
  });
});

describe("a person's confirmation of the proposed industry", () => {
  const docs: SourceDocument[] = ['rhp', 'xls'].map((docId) => ({
    docId, fileName: `${docId}.pdf`, docType: docId === 'xls' ? 'EXPOSURE_SUMMARY' : 'RHP', title: docId, versionLabel: '', versionDate: null, sourceOwner: '', confidentiality: docId === 'xls' ? 'RESTRICTED' : 'PUBLIC', checksumSha256: '', sizeBytes: 0,
    mediaType: 'application/pdf', ingestedAt: '2026-10-14T10:00:00+05:30', ingestedBy: 'u', pageCount: 1, ocrPages: [], hierarchyRank: docId === 'xls' ? 4 : 1,
  }));
  const report = cand('issuer.industryReport', 'Independent Market Report on Hydraulic Presses and Machine Tools in India', { page: 4 });
  const confirmation = { eventId: 'e7', kind: 'selection' as const, value: 'Industrial Machinery', unit: 'TEXT' as const, reason: 'Confirmed with Mid Office', candidateId: 'rhp/issuer.industry/book', by: 'Asha Rao', at: '2026-10-14T11:00:00+05:30' };
  const field = (rows: string[]) => resolveFields({ docs, candidates: deriveIndustry([report, book(rows)]), params: DEFAULT_PARAMS, overrides: { 'issuer.industry': confirmation } }).fields['issuer.industry'];

  it('holds while the proposal gives the value the person confirmed', () => {
    const f = field(BOOK);
    expect(f).toMatchObject({ value: 'Industrial Machinery', status: 'reviewer-resolved' });
    expect(f.override?.eventId).toBe('e7');
  });

  it('does not move to another value the proposal gives later (a renamed row of the book): a person selects again', () => {
    const f = field(BOOK.map((r) => (r === 'Industrial Machinery' ? 'Engineering and Machinery' : r)));
    expect(f.value).toBe('Engineering and Machinery');
    expect(f.status).not.toBe('reviewer-resolved');
    expect(f.override).toBeFalsy();
    expect(f.notes).toContain('Asha Rao selected Industrial Machinery on 14 Oct 2026, 11:00 IST; the reading selected now gives Engineering and Machinery, so the selection no longer applies. Select a value again.');
  });

  it('does not hold once the reading selected is gone (the book now gives two proposals of other names)', () => {
    const f = resolveFields({ docs, candidates: deriveIndustry([cand('issuer.industryReport', 'Industry Report on Forgings and Castings'), book(['Engineering Goods', 'Machinery Makers'])]), params: DEFAULT_PARAMS, overrides: { 'issuer.industry': confirmation } }).fields['issuer.industry'];
    expect(f.status).not.toBe('reviewer-resolved');
    expect(f.override).toBeFalsy();
    expect(f.value).not.toBe('Industrial Machinery');
    expect(f.notes).toContain('Asha Rao selected Industrial Machinery on 14 Oct 2026, 11:00 IST; that reading is no longer among the readings of this value, so the selection no longer applies. Select a value again.');
  });

  it('does not hold once the document of the reading selected is removed', () => {
    const f = resolveFields({ docs, candidates: deriveIndustry([report, book()]), params: DEFAULT_PARAMS, overrides: { 'issuer.industry': confirmation }, excludedDocIds: ['rhp'] }).fields['issuer.industry'];
    expect(f.status).not.toBe('reviewer-resolved');
    expect(f.override).toBeFalsy();
    expect(f.notes!.some((n) => n.startsWith('Asha Rao selected Industrial Machinery on 14 Oct 2026, 11:00 IST; that reading is now set aside ('))).toBe(true);
  });

  it('of a table: holds while the table is the one selected, by its fingerprint, and not once it changes', () => {
    const t1 = book();
    const t2 = book(['Defence Systems', 'Lending and Insurance']);
    const sel = (value: Candidate, key: string | null) =>
      resolveFields({ docs, candidates: [value], params: DEFAULT_PARAMS, overrides: { 'exp.industryBook': { eventId: 'e9', kind: 'selection', value: null, unit: 'TABLE', reason: 'Checked', candidateId: value.id, valueKey: key, by: 'Asha Rao', at: '2026-10-14T11:00:00+05:30' } } }).fields['exp.industryBook'];
    expect(sel(t1, valueKey(t1.value)).status).toBe('reviewer-resolved');
    const moved = sel(t2, valueKey(t1.value));
    expect(moved.status).not.toBe('reviewer-resolved');
    expect(moved.notes).toContain('Asha Rao selected a reading on 14 Oct 2026, 11:00 IST; the reading selected now gives another table, so the selection no longer applies. Select a value again.');
  });

  it('in a case manifest, confirms one proposal, or the one it names of several, and never picks among several', () => {
    const one = industry(deriveIndustry([report, book()]));
    expect(confirmedIndustry(one)?.value).toBe('Industrial Machinery');
    const two = industry(deriveIndustry([cand('issuer.industryReport', 'Industry Report on Forgings and Castings'), book(['Engineering Goods', 'Industrial Machinery'])]));
    expect(two).toHaveLength(2);
    expect(confirmedIndustry(two)).toBeUndefined();
    expect(confirmedIndustry(two, 'industrial machinery')?.id).toBe('rhp/issuer.industry/book-1');
    expect(confirmedIndustry(two, 'Packaging')).toBeUndefined();
    // one proposal and an exchange's own classification that differs: a person chooses between them
    const stated = cand('issuer.industry', 'Defence', { docId: 'nse', page: null, hierarchyRank: 2 });
    const withExchange = industry(deriveIndustry([stated, cand('issuer.industryReport', 'Industry Report on Machine Tools'), book()]));
    expect(withExchange.map((c) => c.value)).toEqual(['Defence', 'Industrial Machinery']);
    expect(confirmedIndustry(withExchange)).toBeUndefined();
    expect(confirmedIndustry(withExchange, 'Industrial Machinery')?.id).toBe('rhp/issuer.industry/book');
    // readings that agree: the proposal is confirmed
    const agreeing = industry(deriveIndustry([cand('issuer.industry', 'Industrial Machinery', { docId: 'nse', page: null, hierarchyRank: 2 }), cand('issuer.industryReport', 'Industry Report on Machine Tools'), book()]));
    expect(confirmedIndustry(agreeing)?.id).toBe('rhp/issuer.industry/book');
  });
});

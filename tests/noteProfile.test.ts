/**
 * The industry profile and the strengths of the IC note: the readers that fill them, on made-up
 * pages. (The sections themselves are tested on the reference case in noteCompleteness.test.ts.)
 */
import { describe, expect, it } from 'vitest';
import { newContext } from '../src/engine/extract/common';
import { extractRhp } from '../src/engine/extract/rhp';
import type { Line, ParsedDocument, ParsedPage, SourceDocument, TableValue } from '../src/engine/types';

/** A line of text cells: [x, text] pairs; a cell is five points wide per character. */
function line(y: number, ...cells: [number, string][]): Line {
  const cs = cells.map(([x0, text]) => ({ text, x0, x1: x0 + text.length * 5, y, h: 9 }));
  return { y, x0: cs[0].x0, x1: cs[cs.length - 1].x1, h: 9, text: cs.map((c) => c.text).join(' '), cells: cs };
}

function page(pageNo: number, section: string, rows: [number, string][]): ParsedPage {
  const lines = rows.map(([x, t], i) => line(760 - 12 * i, [x, t]));
  return { pageNo, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section };
}

function offerDocument(pages: ParsedPage[]) {
  const doc: SourceDocument = {
    docId: 'rhp', fileName: 'rhp.pdf', docType: 'RHP', title: 'RHP', versionLabel: '', versionDate: null, sourceOwner: '', confidentiality: 'PUBLIC', checksumSha256: '', sizeBytes: 0,
    mediaType: 'application/pdf', ingestedAt: '2026-10-14T10:00:00+05:30', ingestedBy: 'u', pageCount: pages.length, ocrPages: [], hierarchyRank: 1,
  };
  const parsed: ParsedDocument = { docId: 'rhp', pages, printedPageIndex: {}, sections: [], warnings: [] };
  const ctx = newContext(doc, parsed);
  extractRhp(ctx);
  return ctx;
}

const rowsOf = (ctx: ReturnType<typeof offerDocument>, key: string) => (ctx.out.find((c) => c.fieldKey === key)?.value as TableValue | undefined)?.rows ?? null;

describe('strengths', () => {
  it('lists the qualitative factors of "Basis for Offer Price", without what is printed under each', () => {
    const ctx = offerDocument([
      page(120, 'BASIS FOR OFFER PRICE', [
        [54, 'Qualitative Factors'],
        [54, 'Some of the qualitative factors which form the basis for computing the Offer Price are:'],
        [54, '1. Trusted maker of steel kitchen goods with a wide network of dealers across the north of'],
        [72, 'India;'],
        [72, 'Our Company has sold kitchen goods since its founding and its dealers reach most towns of the north.'],
        [54, '2. Two plants close to the ports of the west coast, with room to grow'],
        [90, '• The plants run three shifts and were built with the help of a loan from the state.'],
        [54, '3. Experienced promoters and management team.'],
        [54, '2. Quantitative Factors'],
        [54, 'Some of the information presented below relating to our Company is based on the restated statements.'],
      ]),
    ]);
    expect(rowsOf(ctx, 'issuer.strengths')).toEqual([
      ['Trusted maker of steel kitchen goods with a wide network of dealers across the north of India', 120],
      ['Two plants close to the ports of the west coast, with room to grow', 120],
      ['Experienced promoters and management team', 120],
    ]);
  });

  it('takes the strengths of "Our Business" where "Basis for Offer Price" only refers to them', () => {
    const ctx = offerDocument([
      page(100, 'BASIS FOR OFFER PRICE', [
        [72, 'QUALITATIVE FACTORS'],
        [72, 'For a detailed discussion on the qualitative factors which form the basis for computing the price, please'],
        [72, 'refer to the chapter titled "Our Business" beginning on page 150 of this Red Herring Prospectus.'],
        [72, 'QUANTITATIVE FACTORS'],
      ]),
      page(150, 'OUR BUSINESS', [
        [72, 'OUR COMPETITIVE STRENGTHS'],
        [72, 'We believe that the following attributes have contributed to our growth and give us an edge over our'],
        [72, 'rivals in each of the markets that we serve, and in the towns of the north where we have our yards:'],
        [72, 'A wide fleet of cranes for hire across the country:'],
        [72, 'As of the date of this document, we own a fleet of cranes of many sizes, which we hire out to builders and'],
        [72, 'to plants across the country. The breakdown of the fleet by the age of the cranes is as follows:'],
        [72, 'Age of the fleet Number of cranes Share of the fleet'],
        [72, 'Less than five years old 116 43.7%'],
        [72, 'As certified by the statutory auditor of our Company by way of a certificate dated the first of the month.'],
        [72, 'Trained crane operators'],
        [72, 'We train each operator for six weeks before the first job and again every year on the safety rules of sites.'],
        [72, 'For further details regarding the qualifications and experience of our Promoters and Directors, see the'],
        [72, 'chapter titled "Our Management" beginning on page 190 of this Red Herring Prospectus for the details.'],
        [72, 'OUR BUSINESS STRATEGY'],
        [72, 'Grow the fleet in the south:'],
      ]),
    ]);
    expect(rowsOf(ctx, 'issuer.strengths')).toEqual([
      ['A wide fleet of cranes for hire across the country', 150],
      ['Trained crane operators', 150],
    ]);
  });
});

describe('market size and growth', () => {
  const ctx = () =>
    offerDocument([
      page(90, 'INDUSTRY OVERVIEW', [
        [54, 'Indian Kitchen Goods Market'],
        [54, 'The Indian kitchen goods market was valued at ₹ 512 billion in Fiscal 2026 and is expected to grow at a CAGR'],
        [54, 'of 9.5% to reach ₹ 805 billion by Fiscal 2031, led by demand from new homes in the towns of the country.'],
        [54, 'Exhibit 4: Kitchen goods market, ₹ billion'],
        [54, "India's GDP grew at 7.1% in Fiscal 2026 and the economy is expected to reach USD 5 trillion by Fiscal 2028."],
        [54, 'The global kitchen goods market is expected to grow from USD 290 billion in 2025 to USD 380 billion by 2030'],
        [54, 'at a CAGR of 5.7%, with most of the growth in the large cities of the east and the south of the world.'],
        [54, 'The Indian paint market is expected to grow from ₹ 700 billion in Fiscal 2026 to ₹ 1,050 billion by Fiscal'],
        [54, '2031, as new homes are built and old ones are painted again in the towns and the cities of the country.'],
        [54, 'Steel Cookware Segment The steel cookware segment in India is expected to grow from ₹ 96 billion in Fiscal'],
        [54, '2026 to ₹ 141 billion by Fiscal 2031, a CAGR of 7.9%, as more homes buy pots and pans made of steel.'],
      ]),
      page(160, 'OUR BUSINESS', [[72, 'We are a maker of steel kitchen goods for homes and hotels across India.']]),
    ]);

  it('quotes, with their pages, the sentences that size the market of the issuer\'s industry', () => {
    expect(rowsOf(ctx(), 'issuer.industryMarket')).toEqual([
      ['The Indian kitchen goods market was valued at ₹ 512 billion in Fiscal 2026 and is expected to grow at a CAGR of 9.5% to reach ₹ 805 billion by Fiscal 2031, led by demand from new homes in the towns of the country.', 90],
      ['The global kitchen goods market is expected to grow from USD 290 billion in 2025 to USD 380 billion by 2030 at a CAGR of 5.7%, with most of the growth in the large cities of the east and the south of the world.', 90],
      ['The steel cookware segment in India is expected to grow from ₹ 96 billion in Fiscal 2026 to ₹ 141 billion by Fiscal 2031, a CAGR of 7.9%, as more homes buy pots and pans made of steel.', 90],
    ]);
  });

  it('leaves out captions, the economy, and markets of other industries', () => {
    const text = JSON.stringify(rowsOf(ctx(), 'issuer.industryMarket'));
    expect(text).not.toMatch(/Exhibit|GDP|paint/);
  });
});

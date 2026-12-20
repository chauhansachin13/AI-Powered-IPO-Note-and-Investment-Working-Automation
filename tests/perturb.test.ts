// The rewrite rules of the robustness bench (src/cli/perturb.ts): each changes how something is
// printed and never what it says. The strings are made up.

import { describe, expect, it } from 'vitest';
import { PERTURBATIONS, bracketsToMinus, perturbDocument, regroup, rewriteDates, rewriteFiscal, swapOfferIssue } from '../src/cli/perturb';
import type { ParsedDocument, SourceDocument } from '../src/engine/types';

const rule = (id: string) => PERTURBATIONS.find((p) => p.id === id)!;
const row = { index: 0, cells: 3, figureRow: true };

describe('dates in another form', () => {
  it('writes every form of a date in the form asked for', () => {
    expect(rewriteDates('As at March 31, 2021 and 30th September, 2021', 'dmy')).toBe('As at 31 March 2021 and 30 September 2021');
    expect(rewriteDates('For the year ended 31 March 2021', 'mdy')).toBe('For the year ended March 31, 2021');
    expect(rewriteDates('March 31, 2021', 'dots')).toBe('31.03.2021');
    expect(rewriteDates('31.03.2021', 'slashes')).toBe('31/03/2021');
    expect(rewriteDates('March 31, 2021', 'short')).toBe('31-Mar-21');
    expect(rewriteDates('March 3, 2021', 'dmy-ordinal')).toBe('3rd March, 2021');
    expect(rewriteDates('MARCH 31, 2021', 'dmy')).toBe('31 MARCH 2021');
  });
  it('leaves alone what is not a date', () => {
    expect(rewriteDates('the Company may 12, 2021 times', 'dots')).toBe('the Company may 12, 2021 times');
    expect(rewriteDates('1,234.56 and 12.345.2021', 'mdy')).toBe('1,234.56 and 12.345.2021');
    expect(rewriteDates('Section 31.13.2021', 'mdy')).toBe('Section 31.13.2021');
  });
});

describe('financial years in another form', () => {
  it('finds the year that ends', () => {
    expect(rewriteFiscal('Fiscal 2021', 'fy-range')).toBe('FY 2020-21');
    expect(rewriteFiscal('FY 2020-21', 'fiscal')).toBe('Fiscal 2021');
    expect(rewriteFiscal('FY21', 'fy')).toBe('FY 2021');
    expect(rewriteFiscal('Financial Year 2020-2021', 'fy-short')).toBe('FY21');
    expect(rewriteFiscal('F.Y. 2020-21', 'financial-year')).toBe('Financial Year 2020-21');
  });
  it('leaves alone a range that is not one year, and a figure', () => {
    expect(rewriteFiscal('FY 2019-21', 'fiscal')).toBe('FY 2019-21');
    expect(rewriteFiscal('FY 2021,345', 'fiscal')).toBe('FY 2021,345');
  });
});

describe('"Offer" and "Issue" exchanged', () => {
  it('keeps the case of each word', () => {
    expect(swapOfferIssue('Bid/Offer Opens On')).toBe('Bid/Issue Opens On');
    expect(swapOfferIssue('BID/ISSUE CLOSES ON')).toBe('BID/OFFER CLOSES ON');
    expect(swapOfferIssue('the issue price and the Offer Price')).toBe('the offer price and the Issue Price');
  });
  it('keeps the phrases every offer document writes one way', () => {
    expect(swapOfferIssue('Fresh Issue and Offer for Sale')).toBe('Fresh Issue and Offer for Sale');
    expect(swapOfferIssue('issued and subscribed capital of the Issuer')).toBe('issued and subscribed capital of the Issuer');
    expect(swapOfferIssue('Initial Public Offering')).toBe('Initial Public Offering');
    expect(swapOfferIssue('a bonus issue before the Offer')).toBe('a bonus issue before the Issue');
  });
});

describe('figures in another form', () => {
  it('writes a bracketed negative with a minus sign', () => {
    expect(bracketsToMinus('(1,234.56)')).toBe('-1,234.56');
    expect(bracketsToMinus('(A)')).toBe('(A)');
    expect(bracketsToMinus('1,234.56')).toBe('1,234.56');
  });
  it('groups the digits the other way and keeps their value', () => {
    expect(regroup('12,34,567.89', 'thousands')).toBe('1,234,567.89');
    expect(regroup('1,234,567', 'indian')).toBe('12,34,567');
    expect(regroup('(12,34,567)', 'thousands')).toBe('(1,234,567)');
    expect(regroup('12,345', 'thousands')).toBe('12,345');
    expect(regroup('Note 12,34,567', 'thousands')).toBe('Note 12,34,567');
  });
});

describe('the rules', () => {
  it('have ids of their own', () => {
    expect(new Set(PERTURBATIONS.map((p) => p.id)).size).toBe(PERTURBATIONS.length);
  });
  it('change a row label only in a row of figures', () => {
    expect(rule('labels-upper').cell('Total assets', row)).toBe('TOTAL ASSETS');
    expect(rule('labels-upper').cell('Total assets', { ...row, figureRow: false })).toBe('Total assets');
    expect(rule('labels-title').cell('Profit before tax', row)).toBe('Profit Before Tax');
    expect(rule('labels-sentence').cell('TOTAL EQUITY AND LIABILITIES', row)).toBe('Total equity and liabilities');
  });
  it('write the rupee sign and the scales another way', () => {
    expect(rule('rupee-rs').cell('₹ 10 each', row)).toBe('Rs. 10 each');
    expect(rule('rs-rupee').cell('(Rs. in lakhs)', row)).toBe('(₹ in lakhs)');
    expect(rule('scale-lacs').cell('(₹ in Lakhs)', row)).toBe('(₹ in Lacs)');
    expect(rule('scale-plural').cell('₹ in million', row)).toBe('₹ in millions');
    expect(rule('scale-plural').cell('₹ in lakhs', row)).toBe('₹ in lakh');
  });
});

describe('a document rewritten', () => {
  const doc = (docType: string) => ({ docId: 'd1', docType, fileName: 'made-up.pdf' }) as unknown as SourceDocument;
  const parsed = (): ParsedDocument =>
    ({
      docId: 'd1',
      pages: [
        {
          pageNo: 1,
          printedPage: null,
          width: 600,
          height: 800,
          source: 'text',
          text: 'Bid/Offer Opens On March 3, 2021\nTotal assets 1,234.56 (78.90)',
          lines: [
            { y: 700, x0: 50, x1: 400, h: 10, text: 'Bid/Offer Opens On March 3, 2021', cells: [{ text: 'Bid/Offer Opens On March 3, 2021', x0: 50, x1: 400, y: 700, h: 10 }] },
            {
              y: 600,
              x0: 50,
              x1: 400,
              h: 10,
              text: 'Total assets 1,234.56 (78.90)',
              cells: [
                { text: 'Total assets', x0: 50, x1: 150, y: 600, h: 10 },
                { text: '1,234.56', x0: 250, x1: 300, y: 600, h: 10 },
                { text: '(78.90)', x0: 350, x1: 400, y: 600, h: 10 },
              ],
            },
          ],
        },
      ],
      printedPageIndex: {},
      sections: [],
      warnings: [],
    }) as unknown as ParsedDocument;

  it('keeps cells, lines and page text in step, and every cell in its place', () => {
    const p = parsed();
    const n = perturbDocument(doc('RHP'), p, rule('offer-issue'));
    expect(n).toBe(1);
    expect(p.pages[0].lines[0].cells[0].text).toBe('Bid/Issue Opens On March 3, 2021');
    expect(p.pages[0].lines[0].text).toBe('Bid/Issue Opens On March 3, 2021');
    expect(p.pages[0].text).toBe('Bid/Issue Opens On March 3, 2021\nTotal assets 1,234.56 (78.90)');
    expect(p.pages[0].lines[1].cells.map((c) => [c.x0, c.x1])).toEqual([[50, 150], [250, 300], [350, 400]]);
  });
  it('rewrites only the offer documents, never the bank\'s own files', () => {
    const p = parsed();
    expect(perturbDocument(doc('INVESTMENT_POLICY'), p, rule('offer-issue'))).toBe(0);
    expect(p.pages[0].text).toContain('Bid/Offer');
  });
  it('writes a negative with a minus sign only where the cell is a figure', () => {
    const p = parsed();
    perturbDocument(doc('RHP'), p, rule('negatives-minus'));
    expect(p.pages[0].lines[1].text).toBe('Total assets 1,234.56 -78.90');
  });
});

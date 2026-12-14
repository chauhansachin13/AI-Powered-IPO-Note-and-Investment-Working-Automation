// The period check of an AI reading (src/engine/ai/periodCheck.ts): a value asked for one period
// must be printed for that period. These tests cover the places the check could be fooled into
// passing a figure of another period: a sentence that names one year and gives the figure of the
// year before, a column dated by something other than its own heading, the forms of a period the
// passage rule could not read, a row of figures on a page stored without its cells, and a figure
// under a heading the table reader does not build a table for; and one place where it turned away
// right figures: tables that print the period as the row label.
// Every page here is made up: the company, the dates and the figures belong to no real offer.

import { describe, expect, it } from 'vitest';
import { buildCorpus, buildPagesFile, type CorpusPage } from '../src/engine/ai/corpus';
import { checkPeriod, type PeriodCheck } from '../src/engine/ai/periodCheck';
import type { Line, ParsedDocument, ParsedPage, SourceDocument } from '../src/engine/types';

// ---------------------------------------------------------------------------------------------
// Made-up pages
// ---------------------------------------------------------------------------------------------

/** A line of text cells: [x, text] pairs; a cell is five points wide per character. */
function line(y: number, ...cells: [number, string][]): Line {
  const cs = cells.map(([x0, text]) => ({ text, x0, x1: x0 + text.length * 5, y, h: 9 }));
  return { y, x0: cs[0].x0, x1: cs[cs.length - 1].x1, h: 9, text: cs.map((c) => c.text).join(' '), cells: cs };
}
/** A line of cells with their boxes given: [x0, x1, text] (a heading in a smaller font). */
function boxed(y: number, ...cells: [number, number, string][]): Line {
  const cs = cells.map(([x0, x1, text]) => ({ text, x0, x1, y, h: 9 }));
  return { y, x0: cs[0].x0, x1: cs[cs.length - 1].x1, h: 9, text: cs.map((c) => c.text).join(' '), cells: cs };
}
function page(lines: Line[], pageNo = 1): ParsedPage {
  return { pageNo, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section: null };
}
/** A figure cell that ends at the given right edge, as figures in a column do. */
const fig = (right: number, text: string): [number, string] => [right - text.length * 5, text];
const C = [370, 460, 550]; // the right edges of three columns of figures
const row = (y: number, label: string, ...figures: string[]): Line => line(y, [60, label], ...figures.map((f, i) => fig(C[i], f)));
const YEARS = (y: number) => line(y, [60, 'Particulars'], fig(C[0], 'Fiscal 2026'), fig(C[1], 'Fiscal 2025'), fig(C[2], 'Fiscal 2024'));
const prose = (y: number, text: string) => line(y, [60, text]);

function sourceDocument(docId: string): SourceDocument {
  return {
    docId, fileName: `${docId}.pdf`, docType: 'RHP', title: docId, versionLabel: '', versionDate: null, sourceOwner: '', confidentiality: 'PUBLIC', checksumSha256: '', sizeBytes: 0,
    mediaType: 'application/pdf', ingestedAt: '2026-10-14T10:00:00+05:30', ingestedBy: 'u', pageCount: 1, ocrPages: [], hierarchyRank: 1,
  };
}
/** The page as the period check gets it: through the page file, with the cells of every line. */
function corpusPage(p: ParsedPage): CorpusPage {
  const docs = [sourceDocument('rhp')];
  const parsed: ParsedDocument = { docId: 'rhp', pages: [p], printedPageIndex: {}, sections: [], warnings: [] };
  const out = buildCorpus(buildPagesFile(docs, { rhp: parsed }), docs)[0];
  if (!out.cells) throw new Error('the made-up page lost its cells');
  return out;
}
/** The same page from a page file written before the cells were kept. */
const withoutCells = (p: CorpusPage): CorpusPage => ({ ...p, cells: null });
const spanOf = (p: CorpusPage, text: string) => {
  const start = p.text.indexOf(text);
  if (start < 0) throw new Error(`not on the page: ${text}`);
  if (p.text.indexOf(text, start + 1) >= 0) throw new Error(`more than once on the page: ${text}`);
  return { start, end: start + text.length };
};
const check = (p: CorpusPage, quote: string, figure: string, period: string): PeriodCheck => checkPeriod(p, spanOf(p, quote), figure, period)!;
/** One sentence (or line) under a heading, as a page of the management's discussion prints it. */
const onePassage = (...texts: string[]) => corpusPage(page([prose(760, 'Results of operations'), ...texts.map((t, i) => prose(740 - i * 12, t))]));

// ---------------------------------------------------------------------------------------------
describe('the period check', () => {
  // -------------------------------------------------------------------------------------------
  describe('a passage settles the period only where each period it names has one figure of the kind asked for', () => {
    it('turns away the figure of a comparison year that the sentence does not name', () => {
      const t = 'Our total income was ₹ 7,325.18 million for Fiscal 2026 as against ₹ 6,409.52 million for the previous financial year.';
      const p = onePassage(t);
      expect(check(p, t, '6,409.52', 'FY2026')).toMatchObject({ ok: false, by: 'none' });
      // a quote of the comparison clause alone is read with the rest of its line
      expect(check(p, '₹ 6,409.52 million for the previous financial year', '6,409.52', 'FY2026')).toMatchObject({ ok: false, by: 'none' });
    });

    it('does not let the page settle a passage that names no year but speaks of the year before', () => {
      const p = corpusPage(page([prose(760, 'Results of operations for Fiscal 2026'), prose(740, 'Our total income for the previous financial year was ₹ 6,409.52 million.')]));
      const r = check(p, 'Our total income for the previous financial year was ₹ 6,409.52 million.', '6,409.52', 'FY2026');
      expect(r).toMatchObject({ ok: false, by: 'none' });
    });

    it('pairs a percentage with a year only among the percentages of the passage', () => {
      const t = 'Revenue from operations of ₹ 7,214.36 million in Fiscal 2026 was 16.42% higher than in Fiscal 2025.';
      const p = onePassage(t);
      // one amount and one percentage for two years: neither is paired with a year by counting
      expect(check(p, t, '16.42', 'FY2025')).toMatchObject({ ok: false, by: 'none' });
      expect(check(p, t, '7,214.36', 'FY2025')).toMatchObject({ ok: false, by: 'none' });

      const r = 'Our EBITDA margin was 17.53% and 16.88% in Fiscal 2026 and Fiscal 2025, respectively, on revenue from operations of ₹ 7,214.36 million.';
      const q = onePassage(r);
      expect(check(q, r, '16.88', 'FY2025')).toMatchObject({ ok: true, by: 'order' });
      expect(check(q, r, '17.53', 'FY2026')).toMatchObject({ ok: true, by: 'order' });
      expect(check(q, r, '16.88', 'FY2026')).toMatchObject({ ok: false, by: 'order' });
    });

    it('does not take the period of another sentence on the same line for a figure it does not give', () => {
      const p = onePassage('Our finance costs for Fiscal 2024 were ₹ 152.73 million. Our finance costs', 'were ₹ 196.48 million in the latest year under review.');
      expect(check(p, 'Our finance costs\nwere ₹ 196.48 million', '196.48', 'FY2024')).toMatchObject({ ok: false });
    });

    it('reads a sentence that runs over two lines whole', () => {
      // the quote is the second line; the year is named on the first
      const p = corpusPage(page([prose(760, 'Results of operations for Fiscal 2026'), prose(740, 'In Fiscal 2025, our revenue from operations'), prose(728, 'was ₹ 6,187.09 million.')]));
      expect(check(p, 'was ₹ 6,187.09 million', '6,187.09', 'FY2026')).toMatchObject({ ok: false, by: 'passage' });
      expect(check(p, 'was ₹ 6,187.09 million', '6,187.09', 'FY2025')).toMatchObject({ ok: true, by: 'passage' });
      // the quote is the first line; the year is named on the next
      const q = corpusPage(page([prose(760, 'Results of operations for Fiscal 2026'), prose(740, 'Our revenue from operations was ₹ 6,187.09 million in'), prose(728, 'Fiscal 2025, as set out below.')]));
      expect(check(q, 'Our revenue from operations was ₹ 6,187.09 million', '6,187.09', 'FY2026')).toMatchObject({ ok: false, by: 'passage' });
      expect(check(q, 'Our revenue from operations was ₹ 6,187.09 million', '6,187.09', 'FY2025')).toMatchObject({ ok: true, by: 'passage' });
    });

    it('still takes the one figure of a sentence that names one period', () => {
      const t = 'Our finance costs for Fiscal 2024 were ₹ 152.73 million.';
      const p = onePassage(t);
      expect(check(p, t, '152.73', 'FY2024')).toMatchObject({ ok: true, by: 'passage' });
      expect(check(p, t, '152.73', 'FY2025')).toMatchObject({ ok: false, by: 'passage' });
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('a column is dated only by its own heading', () => {
    const KPI = [
      prose(750, 'Key performance indicators'),
      line(736, [400, '(₹ in million, except percentages)']),
      YEARS(722),
      row(706, 'EBITDA', '1,276.45', '1,108.32', '957.61'),
      row(694, 'EBITDA Margin (%)', '17.53', '16.88', '15.92'),
    ];

    it('does not date the columns of a table of other companies by the table above it', () => {
      const p = corpusPage(
        page([...KPI, prose(640, 'Listed peers'), line(626, [60, 'Particulars'], fig(C[0], 'Our Company'), fig(C[1], 'Peer A'), fig(C[2], 'Peer B')), row(610, 'EBITDA Margin (%)', '17.53', '22.71', '14.07')]),
      );
      expect(check(p, 'EBITDA Margin (%) 17.53 22.71 14.07', '22.71', 'FY2025')).toMatchObject({ ok: false });
      expect(check(p, 'EBITDA Margin (%) 17.53 22.71 14.07', '14.07', 'FY2024')).toMatchObject({ ok: false });
      // the table above is still dated by its headings
      expect(check(p, 'EBITDA Margin (%) 17.53 16.88 15.92', '16.88', 'FY2025')).toMatchObject({ ok: true, by: 'column' });
    });

    it('does not date columns headed in words by the table above them', () => {
      const p = corpusPage(
        page([
          prose(750, 'SUMMARY OF RESTATED STATEMENT OF PROFIT AND LOSS'),
          line(736, [430, '(₹ in million)']),
          YEARS(722),
          row(706, 'Revenue from operations', '7,214.36', '6,187.09', '5,302.44'),
          row(694, 'Other income', '64.27', '52.81', '43.19'),
          prose(640, 'Revenue by market for Fiscal 2025'),
          line(626, [60, 'Particulars'], fig(C[0], 'Domestic'), fig(C[1], 'Exports'), fig(C[2], 'Total')),
          row(610, 'Revenue from operations', '4,870.25', '1,316.84', '6,187.09'),
        ]),
      );
      const s = 'Revenue from operations 4,870.25 1,316.84 6,187.09';
      expect(check(p, s, '6,187.09', 'FY2024')).toMatchObject({ ok: false });
      expect(check(p, s, '4,870.25', 'FY2026')).toMatchObject({ ok: false });
    });

    it('does not date a column by a dated unit note printed over it', () => {
      const p = corpusPage(
        page([
          prose(750, 'SUMMARY OF RESTATED STATEMENT OF ASSETS AND LIABILITIES'),
          boxed(736, [470, 552, '(₹ in million, as at March 31, 2026)']),
          YEARS(722),
          row(706, 'Total assets', '9,764.18', '8,812.53', '7,903.27'),
          row(694, 'Total equity', '4,026.91', '3,418.06', '2,957.33'),
        ]),
      );
      expect(check(p, 'Total assets 9,764.18 8,812.53 7,903.27', '7,903.27', 'FY2026')).toMatchObject({ ok: false });
      expect(check(p, 'Total assets 9,764.18 8,812.53 7,903.27', '9,764.18', 'FY2026')).toMatchObject({ ok: true, by: 'column' });
    });

    it('does not date a column whose heading names two years', () => {
      const p = corpusPage(
        page([
          prose(750, 'Key performance indicators'),
          boxed(724, [60, 115, 'Particulars'], [315, 370, 'Fiscal 2026'], [405, 460, 'Fiscal 2025'], [478, 552, 'Fiscal 2026 vs Fiscal 2025']),
          row(700, 'Revenue from operations', '7,214.36', '6,187.09', '16.57'),
          row(688, 'EBITDA', '1,276.45', '1,108.32', '15.17'),
        ]),
      );
      expect(check(p, 'Revenue from operations 7,214.36 6,187.09 16.57', '16.57', 'FY2025')).toMatchObject({ ok: false });
      expect(check(p, 'Revenue from operations 7,214.36 6,187.09 16.57', '6,187.09', 'FY2025')).toMatchObject({ ok: true, by: 'column' });
    });

    it('does not date a column by the half of a two-year heading the table reader gave it', () => {
      // the heading of the change column is printed wide, over the column before it as well
      const p = corpusPage(
        page([
          prose(750, 'Key performance indicators'),
          line(736, [400, '(₹ in million, except percentages)']),
          line(722, [60, 'Particulars'], fig(C[0], 'Fiscal 2026'), fig(C[1], 'Fiscal 2025'), fig(C[2], 'Fiscal 2026 vs Fiscal 2025')),
          row(706, 'Revenue from operations', '7,214.36', '6,187.09', '16.57'),
          row(694, 'EBITDA', '1,276.45', '1,108.32', '15.17'),
        ]),
      );
      expect(check(p, 'Revenue from operations 7,214.36 6,187.09 16.57', '16.57', 'FY2025')).toMatchObject({ ok: false });
      expect(check(p, 'EBITDA 1,276.45 1,108.32 15.17', '15.17', 'FY2025')).toMatchObject({ ok: false });
    });

    it('still dates the rows of a statement carried on below a gap by the headings above it', () => {
      const p = corpusPage(
        page([
          prose(750, 'SUMMARY OF RESTATED STATEMENT OF ASSETS AND LIABILITIES'),
          line(736, [430, '(₹ in million)']),
          YEARS(722),
          row(706, 'Total assets', '9,764.18', '8,812.53', '7,903.27'),
          row(694, 'Total equity', '4,026.91', '3,418.06', '2,957.33'),
          row(600, 'Total borrowings', '1,486.25', '1,352.90', '1,214.66'),
          row(588, 'Net worth', '4,026.91', '3,418.06', '2,957.33'),
        ]),
      );
      expect(check(p, 'Total borrowings 1,486.25 1,352.90 1,214.66', '1,352.90', 'FY2025')).toMatchObject({ ok: true, by: 'column' });
      expect(check(p, 'Total borrowings 1,486.25 1,352.90 1,214.66', '1,352.90', 'FY2026')).toMatchObject({ ok: false, by: 'column' });
    });

    it('reads a date printed in figures after another word of the heading', () => {
      // "thousand" ends in "and", "Updated" in "dated": neither is a word before the date
      const p = corpusPage(
        page([
          prose(750, 'SUMMARY OF RESTATED STATEMENT OF ASSETS AND LIABILITIES'),
          boxed(722, [60, 115, 'Particulars'], [315, 370, '₹ thousand 31.03.2026'], [405, 460, 'Updated 31.03.2025'], [495, 550, '₹ thousand 31.03.2024']),
          row(706, 'Total assets', '9,764.18', '8,812.53', '7,903.27'),
          row(694, 'Total equity', '4,026.91', '3,418.06', '2,957.33'),
          row(600, 'Total borrowings', '1,486.25', '1,352.90', '1,214.66'),
          row(588, 'Net worth', '4,026.91', '3,418.06', '2,957.33'),
        ]),
      );
      const s = 'Total borrowings 1,486.25 1,352.90 1,214.66';
      expect(check(p, s, '1,486.25', 'FY2026')).toMatchObject({ ok: true, by: 'column' });
      expect(check(p, s, '1,352.90', 'FY2025')).toMatchObject({ ok: true, by: 'column' });
      expect(check(p, s, '1,352.90', 'FY2026')).toMatchObject({ ok: false, by: 'column' });
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('a passage that names its periods without a lead word', () => {
    const forms: [string, string][] = [
      ['FY26 and FY25', 'Revenue from operations was ₹ 7,214.36 million in FY26 and ₹ 6,187.09 million in FY25.'],
      ['2025-26 and 2024-25', 'Revenue from operations was ₹ 7,214.36 million in 2025-26 against ₹ 6,187.09 million in 2024-25.'],
      ['F.Y. 2025-26 and F.Y. 2024-25', 'Revenue from operations was ₹ 7,214.36 million in F.Y. 2025-26 and ₹ 6,187.09 million in F.Y. 2024-25.'],
      ["FY'26 and FY'25", "Revenue from operations was ₹ 7,214.36 million in FY'26 and ₹ 6,187.09 million in FY'25."],
      ['dates in brackets', 'Total borrowings were ₹ 7,214.36 million (March 31, 2026) and ₹ 6,187.09 million (March 31, 2025).'],
      ['dates in figures', 'Total borrowings were ₹ 7,214.36 million as on 31.03.2026 and ₹ 6,187.09 million as on 31.03.2025.'],
    ];
    for (const [name, t] of forms) {
      it(`goes by the order of the periods: ${name}`, () => {
        const p = onePassage(t);
        expect(check(p, t, '6,187.09', 'FY2026')).toMatchObject({ ok: false });
        expect(check(p, t, '7,214.36', 'FY2025')).toMatchObject({ ok: false });
        expect(check(p, t, '7,214.36', 'FY2026')).toMatchObject({ ok: true, by: 'order' });
        expect(check(p, t, '6,187.09', 'FY2025')).toMatchObject({ ok: true, by: 'order' });
      });
    }

    it('does not let the page settle a passage that gives two figures and names no period', () => {
      const p = corpusPage(page([prose(760, 'Results of operations for Fiscal 2026 and Fiscal 2025'), prose(740, 'Revenue from operations rose to ₹ 7,214.36 million from ₹ 6,187.09 million.')]));
      const t = 'Revenue from operations rose to ₹ 7,214.36 million from ₹ 6,187.09 million.';
      expect(check(p, t, '6,187.09', 'FY2026')).toMatchObject({ ok: false, by: 'none' });
      expect(check(p, t, '7,214.36', 'FY2025')).toMatchObject({ ok: false, by: 'none' });
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('a row of figures on a page stored without its cells', () => {
    const statement = corpusPage(
      page([
        prose(750, 'SUMMARY OF RESTATED STATEMENT OF PROFIT AND LOSS'),
        line(736, [430, '(₹ in million)']),
        YEARS(722),
        line(706, [60, 'Revenue from operations'], [300, '₹'], fig(C[0], '7,214.36'), [385, '₹'], fig(C[1], '6,187.09'), [475, '₹'], fig(C[2], '5,302.44')),
        line(694, [60, 'Other income'], [290, 'Rs.'], fig(C[0], '64.27'), [380, 'Rs.'], fig(C[1], '52.81'), [470, 'Rs.'], fig(C[2], '43.19')),
        row(682, 'Exceptional items', '14.70', 'Nil', '9.85'),
        row(670, 'Other comprehensive income', '3.78', 'N.A.', '2.45'),
        row(658, 'Share of loss of associate', '6.30', '[●]', '4.26'),
        line(646, [60, 'EBITDA Margin'], fig(C[0] - 10, '17.53'), [C[0] - 5, '%'], fig(C[1] - 10, '16.88'), [C[1] - 5, '%'], fig(C[2] - 10, '15.92'), [C[2] - 5, '%']),
      ]),
    );
    const old = withoutCells(statement);
    const asks: [string, string, string, string][] = [
      ['rupee signs in cells of their own', 'Revenue from operations ₹ 7,214.36 ₹ 6,187.09 ₹ 5,302.44', '6,187.09', 'FY2026'],
      ['rupee signs in cells of their own (first column)', 'Revenue from operations ₹ 7,214.36 ₹ 6,187.09 ₹ 5,302.44', '7,214.36', 'FY2024'],
      ['"Rs." in cells of its own', 'Other income Rs. 64.27 Rs. 52.81 Rs. 43.19', '64.27', 'FY2024'],
      ['a "Nil" cell', 'Exceptional items 14.70 Nil 9.85', '14.70', 'FY2024'],
      ['an "N.A." cell', 'Other comprehensive income 3.78 N.A. 2.45', '3.78', 'FY2025'],
      ['a "[●]" cell', 'Share of loss of associate 6.30 [●] 4.26', '6.30', 'FY2024'],
      ['a "%" cell after each figure', 'EBITDA Margin 17.53 % 16.88 % 15.92 %', '16.88', 'FY2026'],
    ];
    for (const [name, quote, figure, period] of asks) {
      it(`sees the whole row with ${name}`, () => {
        const r = check(old, quote, figure, period);
        expect(r).toMatchObject({ ok: false, by: 'none' });
        expect(r.text).toMatch(/one of several in its row/);
        // the page with its cells dates the column
        expect(check(statement, quote, figure, period)).toMatchObject({ ok: false, by: 'column' });
      });
    }
  });

  // -------------------------------------------------------------------------------------------
  describe('a figure under a heading the table reader builds no table for', () => {
    it('goes by the heading over a single column of figures', () => {
      const p = corpusPage(
        page([
          prose(750, 'The Restated Financial Information as at and for the year ended March 31, 2026 is set out in this section.'),
          prose(720, 'Statement of net worth'),
          boxed(706, [60, 115, 'Particulars'], [370, 460, 'As at March 31, 2025']),
          line(690, [60, 'Total equity'], fig(C[1], '3,418.06')),
          line(678, [60, 'Total borrowings'], fig(C[1], '1,352.90')),
        ]),
      );
      expect(check(p, 'Total equity 3,418.06', '3,418.06', 'FY2026')).toMatchObject({ ok: false, by: 'column' });
      expect(check(p, 'Total equity 3,418.06', '3,418.06', 'FY2025')).toMatchObject({ ok: true, by: 'column' });
      // a row further down stands under the same heading
      expect(check(p, 'Total borrowings 1,352.90', '1,352.90', 'FY2026')).toMatchObject({ ok: false, by: 'column' });
    });

    it('goes by a heading printed on two lines', () => {
      const p = corpusPage(
        page([
          prose(750, 'The Restated Financial Information for Fiscal 2026 appears in another section.'),
          boxed(716, [400, 430, 'As at']),
          boxed(706, [370, 460, 'March 31, 2025']),
          line(690, [60, 'Total equity'], fig(C[1], '3,418.06')),
        ]),
      );
      expect(check(p, 'Total equity 3,418.06', '3,418.06', 'FY2026')).toMatchObject({ ok: false, by: 'column' });
      expect(check(p, 'Total equity 3,418.06', '3,418.06', 'FY2025')).toMatchObject({ ok: true, by: 'column' });
    });

    it('goes by the heading of the column of a statement whose other column is not yet known', () => {
      const p = corpusPage(
        page([
          prose(750, 'CAPITALISATION STATEMENT'),
          prose(736, 'The figures below are as at March 31, 2025. The Restated Financial Information for Fiscal 2026 appears elsewhere.'),
          boxed(722, [60, 115, 'Particulars'], [300, 370, 'Pre-Offer as at March 31, 2025'], [400, 460, 'As adjusted for the Offer']),
          line(706, [60, 'Total equity'], fig(C[0], '3,418.06'), fig(C[1], '[●]')),
          line(694, [60, 'Total borrowings'], fig(C[0], '1,352.90'), fig(C[1], '[●]')),
        ]),
      );
      expect(check(p, 'Total equity 3,418.06 [●]', '3,418.06', 'FY2026')).toMatchObject({ ok: false, by: 'column' });
      expect(check(p, 'Total equity 3,418.06 [●]', '3,418.06', 'FY2025')).toMatchObject({ ok: true, by: 'column' });
    });

    it('still goes by the page where the heading over the column names no period', () => {
      const p = corpusPage(
        page([prose(750, 'The Restated Financial Information for Fiscal 2026 is set out in this section.'), boxed(706, [60, 115, 'Particulars'], [400, 460, 'Amount']), line(690, [60, 'Total equity'], fig(C[1], '4,026.91'))]),
      );
      expect(check(p, 'Total equity 4,026.91', '4,026.91', 'FY2026')).toMatchObject({ ok: true, by: 'page' });
      expect(check(p, 'Total equity 4,026.91', '4,026.91', 'FY2023')).toMatchObject({ ok: false, by: 'page' });
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('a table that prints the period as the row label', () => {
    const R = [300, 400, 500];
    const labelled = (y: number, label: string, ...figures: string[]): Line => line(y, [60, label], ...figures.map((f, i) => fig(R[i], f)));
    const labelStyles = [
      ['Fiscal 2026', 'Fiscal 2025', 'Fiscal 2024'],
      ['March 31, 2026', 'March 31, 2025', 'March 31, 2024'],
      ['FY 2025-26', 'FY 2024-25', 'FY 2023-24'],
    ];
    for (const labels of labelStyles) {
      it(`takes the earnings per share of the year the row names (${labels[1]})`, () => {
        const pg = page([
          prose(750, 'BASIS FOR OFFER PRICE'),
          prose(736, '1. Basic and Diluted Earnings per Equity Share (EPS) (face value of ₹ 5 each):'),
          line(722, [60, 'Financial Year ended'], fig(R[0], 'Basic EPS (₹)'), fig(R[1], 'Diluted EPS (₹)'), fig(R[2], 'Weight')),
          labelled(706, labels[0], '13.84', '13.62', '3'),
          labelled(694, labels[1], '11.27', '11.09', '2'),
          labelled(682, labels[2], '9.46', '9.31', '1'),
          labelled(670, 'Weighted Average', '12.33', '12.09'),
        ]);
        const quote = pg.lines[4].text;
        for (const p of [corpusPage(pg), withoutCells(corpusPage(pg))]) {
          expect(check(p, quote, '11.27', 'FY2025')).toMatchObject({ ok: true, by: 'row' });
          expect(check(p, quote, '11.09', 'FY2025')).toMatchObject({ ok: true, by: 'row' });
          expect(check(p, quote, '11.27', 'FY2026')).toMatchObject({ ok: false, by: 'row' });
          // a row that names no period is still not dated
          expect(check(p, 'Weighted Average 12.33 12.09', '12.33', 'FY2026')).toMatchObject({ ok: false, by: 'none' });
        }
      });
    }

    it('takes the return on net worth of the year the row names', () => {
      const pg = page([
        prose(750, '2. Return on Net Worth (RoNW):'),
        line(722, [60, 'Financial Year ended'], fig(R[0], 'RoNW (%)'), fig(R[1], 'Weight')),
        labelled(706, 'Fiscal 2026', '14.92', '3'),
        labelled(694, 'Fiscal 2025', '13.47', '2'),
        labelled(682, 'Fiscal 2024', '12.38', '1'),
      ]);
      const p = corpusPage(pg);
      expect(check(p, 'Fiscal 2025 13.47 2', '13.47', 'FY2025')).toMatchObject({ ok: true, by: 'row' });
      expect(check(p, 'Fiscal 2025 13.47 2', '13.47', 'FY2024')).toMatchObject({ ok: false, by: 'row' });
    });

    it('does not date a row by a label that says more than its period', () => {
      // a statement row that names the latest year, over columns of three years
      const p = corpusPage(page([prose(750, 'SUMMARY OF RESTATED STATEMENT OF PROFIT AND LOSS'), YEARS(722), row(706, 'Profit for the year ended March 31, 2026', '548.20', '472.15', '389.60')]));
      for (const q of [p, withoutCells(p)]) expect(check(q, 'Profit for the year ended March 31, 2026 548.20 472.15 389.60', '472.15', 'FY2026')).toMatchObject({ ok: false });
    });

    it('does not date a row by its label where the columns are parts of the year', () => {
      const pg = page([
        prose(750, 'Revenue by quarter'),
        line(722, [60, 'Financial Year'], fig(R[0], 'Three months ended June 30'), fig(R[1], 'Three months ended September 30')),
        labelled(706, 'Fiscal 2026', '1,742.85', '1,806.13'),
        labelled(694, 'Fiscal 2025', '1,498.36', '1,553.72'),
      ]);
      for (const p of [corpusPage(pg), withoutCells(corpusPage(pg))]) expect(check(p, 'Fiscal 2026 1,742.85 1,806.13', '1,742.85', 'FY2026')).toMatchObject({ ok: false });
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('a passage that names one period and speaks of another by its place', () => {
    const relative: [string, string][] = [
      ['the previous financial year', 'Our revenue from operations grew by 13.48% in Fiscal 2026 over ₹ 5,377.62 million in the previous financial year.'],
      ['the preceding year', 'Compared with ₹ 5,377.62 million in the preceding year, our revenue from operations rose by 13.48% in Fiscal 2026.'],
      ['the corresponding period of the previous year', 'Our finance costs were ₹ 5,377.62 million in the corresponding period of the previous year, and fell in Fiscal 2026.'],
    ];
    for (const [name, t] of relative) {
      it(`does not take the figure of ${name} for the period it names`, () => {
        const r = check(onePassage(t), t, '5,377.62', 'FY2026');
        expect(r).toMatchObject({ ok: false, by: 'none' });
        expect(r.text).toMatch(/speaks of/);
      });
    }

    it('still takes the one figure of a sentence that names its period and no other', () => {
      const t = 'Our revenue from operations grew by 13.48% to ₹ 6,102.55 million in Fiscal 2026.';
      expect(check(onePassage(t), t, '6,102.55', 'FY2026')).toMatchObject({ ok: true, by: 'passage' });
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('the numbers of a passage that are references, not values', () => {
    const refs: [string, string, string, string][] = [
      ['a page reference', 'As at March 31, 2026, our total borrowings were ₹ 1,527.83 million. For details, see “Financial Indebtedness” on page 391.', 'As at March 31, 2026, our total borrowings were ₹ 1,527.83 million.', '1,527.83'],
      ['a note number', 'As at March 31, 2026, our contingent liabilities were ₹ 84.06 million (see Note 41 to the Restated Financial Information).', 'As at March 31, 2026, our contingent liabilities were ₹ 84.06 million', '84.06'],
      ['a footnote marker', 'Our EBITDA(1) was ₹ 812.94 million in Fiscal 2026.', 'Our EBITDA(1) was ₹ 812.94 million in Fiscal 2026.', '812.94'],
      ['an ordinal', 'The revenue from operations of our 3rd plant was ₹ 412.36 million in Fiscal 2026.', 'The revenue from operations of our 3rd plant was ₹ 412.36 million in Fiscal 2026.', '412.36'],
    ];
    for (const [name, text, quote, figure] of refs) {
      it(`does not count ${name} as a figure of the passage`, () => {
        const p = corpusPage(page([prose(760, 'Financial indebtedness'), prose(740, text)]));
        expect(check(p, quote, figure, 'FY2026')).toMatchObject({ ok: true, by: 'passage' });
        expect(check(p, quote, figure, 'FY2025')).toMatchObject({ ok: false, by: 'passage' });
      });
    }

    it('still counts two amounts of a sentence that names one period', () => {
      const t = 'Our total income was ₹ 7,108.25 million for Fiscal 2026 as against ₹ 6,233.90 million a year before (see page 391 and Note 41).';
      const r = check(onePassage(t), t, '6,233.90', 'FY2026');
      expect(r).toMatchObject({ ok: false, by: 'none' });
      expect(r.text).toMatch(/gives 2 figures/);
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('a part of a year written the short way is not the whole year', () => {
    const sentences: [string, string, string][] = [
      ['a half year against a half year', 'Revenue from operations was ₹ 2,987.41 million in H1 FY26 compared to ₹ 2,511.08 million in H1 FY25.', '2,987.41'],
      ['a half year alone', 'Revenue from operations was ₹ 2,987.41 million in H1 FY26.', '2,987.41'],
      ['a quarter against a whole year', 'Revenue from operations was ₹ 1,463.72 million in Q1 FY26 and ₹ 5,702.19 million in FY25.', '1,463.72'],
      ['nine months against a whole year', 'Revenue from operations was ₹ 4,385.06 million in 9M FY26 against ₹ 5,702.19 million in FY25.', '4,385.06'],
      ['a half year of a fiscal written out', 'Revenue from operations was ₹ 2,987.41 million in H1 Fiscal 2026.', '2,987.41'],
      ['a half year in words', 'Revenue from operations was ₹ 2,987.41 million in the first half of Fiscal 2026.', '2,987.41'],
      ['a half year of a range', 'Revenue from operations was ₹ 2,987.41 million in H1 2025-26.', '2,987.41'],
    ];
    for (const [name, t, figure] of sentences) {
      it(`does not take the figure of ${name} for the whole year`, () => {
        // the page names the year in that short form, and nowhere as a whole year
        expect(check(onePassage(t), t, figure, 'FY2026')).toMatchObject({ ok: false });
      });
    }

    it('still reads the whole year the same sentence names', () => {
      const t = 'Revenue from operations was ₹ 5,702.19 million in FY25.';
      expect(check(onePassage(t), t, '5,702.19', 'FY2025')).toMatchObject({ ok: true, by: 'passage' });
    });

    for (const heads of [
      ['H1 FY26', 'FY25', 'FY24'],
      ['Q1 FY26', 'FY25', 'FY24'],
      ['H1 Fiscal 2026', 'Fiscal 2025', 'Fiscal 2024'],
    ]) {
      it(`does not date a column headed ${heads[0]} as the whole year`, () => {
        const pg = page([
          prose(760, 'KEY PERFORMANCE INDICATORS'),
          line(744, [60, 'Particulars'], fig(C[0], heads[0]), fig(C[1], heads[1]), fig(C[2], heads[2])),
          row(728, 'Revenue from operations', '2,987.41', '5,702.19', '4,861.33'),
          row(716, 'EBITDA', '391.52', '742.68', '598.17'),
        ]);
        for (const p of [corpusPage(pg), withoutCells(corpusPage(pg))]) {
          expect(check(p, 'Revenue from operations 2,987.41 5,702.19 4,861.33', '2,987.41', 'FY2026')).toMatchObject({ ok: false });
        }
      });
    }

    it('does not let a page that names only a half year settle the whole year', () => {
      const p = corpusPage(page([prose(760, 'Key performance indicators for H1 FY26'), line(730, [60, 'Revenue from operations'], fig(C[0], '2,987.41'))]));
      expect(check(p, 'Revenue from operations 2,987.41', '2,987.41', 'FY2026')).toMatchObject({ ok: false, by: 'page' });
      // the same page naming the year itself
      const q = corpusPage(page([prose(760, 'Key performance indicators for FY26'), line(730, [60, 'Revenue from operations'], fig(C[0], '5,702.19'))]));
      expect(check(q, 'Revenue from operations 5,702.19', '5,702.19', 'FY2026')).toMatchObject({ ok: true, by: 'page' });
    });

    it('does not date a single column headed by a half year as the whole year', () => {
      const p = corpusPage(
        page([
          prose(760, 'The Restated Financial Information for FY26 is set out in another section.'),
          boxed(730, [60, 115, 'Particulars'], [320, 372, 'H1 FY26']),
          line(714, [60, 'Revenue from operations'], fig(C[0], '2,987.41')),
        ]),
      );
      expect(check(p, 'Revenue from operations 2,987.41', '2,987.41', 'FY2026')).toMatchObject({ ok: false });
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('the heading over a single column of figures, wherever it stands', () => {
    it('reads the heading over a row far down a long column', () => {
      const labels = Array.from({ length: 16 }, (_, i) => `Line item ${String.fromCharCode(65 + i)}`);
      const value = (i: number) => `${(273 + i * 11).toFixed(2)}`;
      const p = corpusPage(
        page([
          prose(770, 'The Restated Financial Information for Fiscal 2026 is set out elsewhere in this document.'),
          prose(756, 'STATEMENT OF NET WORTH'),
          boxed(740, [60, 115, 'Particulars'], [300, 372, 'As at March 31, 2025']),
          ...labels.map((l, i) => line(724 - i * 12, [60, l], fig(C[0], value(i)))),
        ]),
      );
      for (const i of [2, 12, 15]) {
        const q = `${labels[i]} ${value(i)}`;
        expect(check(p, q, value(i), 'FY2026')).toMatchObject({ ok: false, by: 'column' });
        expect(check(p, q, value(i), 'FY2025')).toMatchObject({ ok: true, by: 'column' });
      }
    });

    for (const heading of ['For the year ended March 31, 2025', 'Year ended March 31, 2025']) {
      it(`reads a heading of several words printed on one line: ${heading}`, () => {
        const p = corpusPage(
          page([
            prose(760, 'STATEMENT OF PROFIT AND LOSS'),
            prose(746, 'The Restated Financial Information for Fiscal 2026 is set out elsewhere in this document.'),
            boxed(730, [60, 115, 'Particulars'], [250, 372, heading]),
            line(714, [60, 'Revenue from operations'], fig(C[0], '5,816.39')),
            line(702, [60, 'Other income'], fig(C[0], '47.25')),
          ]),
        );
        expect(check(p, 'Revenue from operations 5,816.39', '5,816.39', 'FY2026')).toMatchObject({ ok: false, by: 'column' });
        expect(check(p, 'Revenue from operations 5,816.39', '5,816.39', 'FY2025')).toMatchObject({ ok: true, by: 'column' });
      });
    }

    for (const x0 of [300, 285, 270]) {
      it(`reads the heading of a statement whose dated heading starts left of its figures (from ${x0})`, () => {
        const p = corpusPage(
          page([
            prose(760, 'CAPITALISATION STATEMENT'),
            prose(746, 'The Restated Financial Information for Fiscal 2026 is set out elsewhere in this document.'),
            boxed(730, [60, 115, 'Particulars'], [x0, 372, 'Pre-Offer as at March 31, 2025'], [400, 470, 'As adjusted for the Offer']),
            line(714, [60, 'Total equity'], fig(C[0], '4,537.18'), fig(470, '[●]')),
            line(702, [60, 'Total borrowings'], fig(C[0], '1,624.09'), fig(470, '[●]')),
          ]),
        );
        expect(check(p, 'Total equity 4,537.18 [●]', '4,537.18', 'FY2026')).toMatchObject({ ok: false, by: 'column' });
        expect(check(p, 'Total equity 4,537.18 [●]', '4,537.18', 'FY2025')).toMatchObject({ ok: true, by: 'column' });
      });
    }

    it('reads the heading over a single column on a page stored without its cells', () => {
      const p = withoutCells(
        corpusPage(
          page([
            prose(750, 'The Restated Financial Information as at and for the year ended March 31, 2026 is set out in this section.'),
            prose(720, 'Statement of net worth'),
            boxed(706, [60, 115, 'Particulars'], [370, 460, 'As at March 31, 2025']),
            line(690, [60, 'Total equity'], fig(C[1], '4,537.18')),
            line(678, [60, 'Total borrowings'], fig(C[1], '1,624.09')),
          ]),
        ),
      );
      expect(check(p, 'Total equity 4,537.18', '4,537.18', 'FY2026')).toMatchObject({ ok: false, by: 'column' });
      expect(check(p, 'Total borrowings 1,624.09', '1,624.09', 'FY2026')).toMatchObject({ ok: false, by: 'column' });
      // without the cells the heading only turns a figure away: the right one is settled by the page as before
      expect(check(p, 'Total equity 4,537.18', '4,537.18', 'FY2025')).toMatchObject({ ok: true, by: 'page' });
    });

    it('does not take the end of a line of running text for a row under a heading, on a page stored without its cells', () => {
      // the figure ends a line, and the line above names the other year of the sentence
      const p = withoutCells(
        corpusPage(
          page([
            prose(760, 'Results of operations'),
            prose(740, 'Our revenue from operations for Fiscal 2026 was ₹ 7,214.36 million as compared to'),
            prose(728, 'revenue from operations of ₹ 6,187.09'),
            prose(716, 'million in the year before, an increase of 14.1%.'),
          ]),
        ),
      );
      expect(check(p, 'revenue from operations of ₹ 6,187.09', '6,187.09', 'FY2026')).toMatchObject({ ok: false });
    });

    it('reads a heading cell that runs two column headings together, at every row of the table', () => {
      // two dates printed as one cell over the first two columns, as a page's text layer can give them
      const labels = Array.from({ length: 16 }, (_, i) => `Line item ${String.fromCharCode(65 + i)}`);
      const v = (i: number, k: number) => `${(1203 + i * 37 + k * 211).toLocaleString('en-IN')}.${String(10 + i).padStart(2, '0')}`;
      const p = corpusPage(
        page([
          prose(770, 'Restated Statement of Assets and Liabilities'),
          prose(760, 'All amounts are in ₹ million unless otherwise stated'),
          boxed(748, [330, 345, 'As at'], [420, 435, 'As at'], [510, 525, 'As at']),
          boxed(744, [60, 115, 'Particulars']),
          boxed(740, [300, 460, 'September 30, 2026 September 30, 2025'], [480, 550, 'March 31, 2026']),
          ...labels.map((l, i) => row(724 - i * 12, l, v(i, 0), v(i, 1), v(i, 2))),
        ]),
      );
      for (const i of [1, 14]) {
        const q = `${labels[i]} ${v(i, 0)} ${v(i, 1)} ${v(i, 2)}`;
        expect(check(p, q, v(i, 0), '6M2026-09')).toMatchObject({ ok: true, by: 'column' });
        expect(check(p, q, v(i, 0), '6M2025-09')).toMatchObject({ ok: false, by: 'column' });
        expect(check(p, q, v(i, 1), '6M2025-09')).toMatchObject({ ok: true, by: 'column' });
        expect(check(p, q, v(i, 1), '6M2026-09')).toMatchObject({ ok: false, by: 'column' });
        expect(check(p, q, v(i, 2), 'FY2026')).toMatchObject({ ok: true, by: 'column' });
      }
    });

    it('still goes by the page on a page stored without its cells where the heading names no period', () => {
      const p = withoutCells(
        corpusPage(page([prose(750, 'The Restated Financial Information for Fiscal 2026 is set out in this section.'), boxed(706, [60, 115, 'Particulars'], [400, 460, 'Amount']), line(690, [60, 'Total equity'], fig(C[1], '4,537.18'))])),
      );
      expect(check(p, 'Total equity 4,537.18', '4,537.18', 'FY2026')).toMatchObject({ ok: true, by: 'page' });
    });
  });
});

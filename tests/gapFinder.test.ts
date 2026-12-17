// The second way to the facts of the issue (extract/gapFinder.ts), on made-up pages.
import { describe, expect, it } from 'vitest';
import { fillGaps } from '../src/engine/extract/gapFinder';
import { ownAccountPages } from '../src/engine/extract/rhp';
import { newContext } from '../src/engine/extract/common';
import { periodFromHeader } from '../src/engine/catalog/periods';

const cell = (text: string, x: number) => ({ text, x0: x, x1: x + text.length * 4, y: 0, h: 8 });
const line = (...c: [string, number][]) => ({ text: c.map((x) => x[0]).join(' '), x0: c[0][1], x1: 500, y: 0, h: 8, cells: c.map(([t, x]) => cell(t, x)) });
const page = (pageNo: number, lines: ReturnType<typeof line>[], section = 'OUR BUSINESS') => ({ pageNo, printedPage: null, width: 600, height: 800, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section });
const ctxOf = (...pages: ReturnType<typeof page>[]) => newContext({ docId: 'd', fileName: 'd.pdf', docType: 'RHP' } as never, { pages, notes: [] } as never);
const have = (ctx: ReturnType<typeof ctxOf>, key: string, value: unknown, period: string | null = null) => void ctx.out.push({ fieldKey: key, period, value, confidence: 0.97, citation: { page: 1 } } as never);
const got = (ctx: ReturnType<typeof ctxOf>) => Object.fromEntries(ctx.out.map((c) => [c.period ? `${c.fieldKey}@${c.period}` : c.fieldKey, c.value]));

describe('facts of the issue found by the words beside them', () => {
  it('dates of the programme: beside, after and under their words', () => {
    const ctx = ctxOf(
      page(1, [
        line(['Dated: January 03, 2026', 400]),
        line(['Anchor Bid opens on : January 08, 2026*', 31], ['Bid/ Issue open on: January 09, 2026', 221]),
        line(['BID OPENS ON/ISSUE PERIOD', 40], ['BID/ISSUE CLOSES ON', 400]),
        line(['Friday, January 09, 2026', 40], ['Tuesday, January 13, 2026', 400]),
      ]),
    );
    fillGaps(ctx);
    expect(got(ctx)).toMatchObject({ 'issue.rhpDate': '2026-01-03', 'issue.anchorBidDate': '2026-01-08', 'issue.openDate': '2026-01-09', 'issue.closeDate': '2026-01-13' });
  });
  it('a date out of the order of the programme is not used, and a value already read is kept', () => {
    const ctx = ctxOf(page(1, [line(['Anchor Investor Bidding Date', 40], ['March 08, 2026', 300]), line(['Issue closes on', 40], ['January 20, 2026', 300])]));
    have(ctx, 'issue.openDate', '2026-01-09');
    have(ctx, 'issue.closeDate', '2026-01-13');
    fillGaps(ctx);
    expect(got(ctx)).toEqual({ 'issue.openDate': '2026-01-09', 'issue.closeDate': '2026-01-13' });
  });
  it('a count worked out from two others is used only where the document prints it', () => {
    const at = (...l: ReturnType<typeof line>[]) => {
      const ctx = ctxOf(page(3, l));
      have(ctx, 'issue.freshIssueShares', 3315000);
      have(ctx, 'issue.ofsShares', 334000);
      fillGaps(ctx);
      return got(ctx)['issue.totalOfferShares'];
    };
    expect(at(line(['Net offer 36,49,000 Equity Shares', 40]))).toBe(3649000);
    expect(at(line(['Net offer 35,00,000 Equity Shares', 40]))).toBeUndefined();
  });
  it('an offer the share capital grows by in full is a fresh issue, whatever the cover table seemed to say', () => {
    const ctx = ctxOf(page(1, [line(['Up to 18,60,800 Equity Shares', 85])]));
    have(ctx, 'cap.preIssueShares', 5163620);
    have(ctx, 'cap.postIssueShares', 7024420);
    have(ctx, 'issue.totalOfferShares', 1860800);
    have(ctx, 'issue.type', 'Offer for sale');
    fillGaps(ctx);
    expect(got(ctx)).toMatchObject({ 'issue.freshIssueShares': 1860800, 'issue.ofsShares': 0, 'issue.type': 'Fresh issue' });
  });
  it('a share count whose words run on above and below it', () => {
    const ctx = ctxOf(page(78, [line(['Equity Shares outstanding prior to the', 72]), line(['58,10,000 Equity Shares of face value of ₹10 each', 248]), line(['Offer as on the date of the RHP', 72])]));
    fillGaps(ctx);
    expect(got(ctx)['cap.preIssueShares']).toBe(5810000);
  });
  it('firms are told apart by the kind of their SEBI registration, and one misspelt once is named once', () => {
    const block = (n: string) => [line([n, 27], ['EXAMPLE REGISTRY PRIVATE LIMITED', 289]), line(['Telephone: +91 1100000000', 27], ['Telephone: 011-00000000', 289]), line(['SEBI Registration Number: INM000000001', 27], ['SEBI Registration Number: INR000000002', 289])];
    const ctx = ctxOf(page(1, block('SAMPLE FINANCIAL SOLUTIONS PRIVATE LIMITED')), page(60, block('Sample Financial Solution Private Limited')));
    fillGaps(ctx);
    expect((got(ctx)['issue.brlms'] as string[]).length).toBe(1);
    expect(got(ctx)['issue.registrar']).toBe('Example Registry Private Limited');
  });
  it('the peer range is read only under a heading of price to earnings', () => {
    const rows = [line(['*Highest', 62], ['65.72', 510]), line(['**Lowest', 62], ['26.59', 510]), line(['***Average', 62], ['46.16', 510])];
    const a = ctxOf(page(147, [line(['Industry P/E', 57]), ...rows], 'BASIS FOR ISSUE PRICE'));
    const b = ctxOf(page(147, [line(['Monthly share prices', 57]), ...rows], 'OTHER'));
    fillGaps(a);
    fillGaps(b);
    expect(got(a)).toEqual({ 'val.peerPeHigh': 65.72, 'val.peerPeLow': 26.59, 'val.peerPeAvg': 46.16 });
    expect(got(b)).toEqual({});
  });
  it('tables of one year to a row: the figures of the group are used where the own accounts are also given', () => {
    const block = (kind: string, a: string, b: string) => [line([`Based on Restated ${kind} Financial Statements`, 50]), line(['Particulars', 55], ['Net Asset Value (NAV) in Rs.', 410]), line(['NAV as on September 30, 2025', 55], ['20.58', 523]), line(['NAV as on March 31, 2025', 55], [a, 523]), line(['NAV as on March 31, 2024', 55], [b, 523])];
    const ctx = ctxOf(page(148, [line(['Net Asset Value per Equity Share', 50]), ...block('Consolidated', '17.66', '31.09'), ...block('Standalone', '17.40', '30.00')], 'BASIS FOR ISSUE PRICE'));
    have(ctx, 'fin.revenue', 1, 'FY2025');
    have(ctx, 'fin.revenue', 1, 'FY2024');
    fillGaps(ctx);
    expect(got(ctx)).toMatchObject({ 'val.navPerShare@FY2025': 17.66, 'val.navPerShare@FY2024': 31.09 });
  });
  it('a part of the assets larger than all of them is dropped', () => {
    const ctx = ctxOf(page(1, [line(['x', 1])]));
    have(ctx, 'fin.totalAssets', 1000, 'FY2025');
    have(ctx, 'fin.currentAssets', 500000, 'FY2025');
    have(ctx, 'fin.nonCurrentAssets', 400, 'FY2025');
    fillGaps(ctx);
    expect(Object.keys(got(ctx))).toEqual(['fin.totalAssets@FY2025', 'fin.nonCurrentAssets@FY2025']);
  });
});

describe('whose accounts and which year', () => {
  it('the pages of the own accounts, in a chapter that also prints the group\'s', () => {
    const chapter = [page(283, [line(['Examination report on Restated Standalone Financial Information', 40])]), page(287, [line(['Balance sheet', 40])]), page(315, [line(['Restated Consolidated Balance Sheet', 40])]), page(316, [line(['Notes', 40])])];
    expect([...ownAccountPages(chapter as never)]).toEqual([283, 287]);
    expect(ownAccountPages(chapter.slice(0, 2) as never).size).toBe(0);
  });
  it('a date in figures broken before its year in a narrow column', () => {
    expect(periodFromHeader('30-09- 2025', 'For the period/year ended on')?.key).toBe('6M2025-09');
    expect(periodFromHeader('31-03- 2025', 'For the period/year ended on')?.key).toBe('FY2025');
  });
});

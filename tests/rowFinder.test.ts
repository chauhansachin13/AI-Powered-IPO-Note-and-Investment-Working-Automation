// The second way to the statement figures (extract/rowFinder.ts), on made-up pages.
import { describe, expect, it } from 'vitest';
import { fillFromRows, findRows, rowName } from '../src/engine/extract/rowFinder';
import { newContext } from '../src/engine/extract/common';

const cell = (text: string, x: number) => ({ text, x0: x, x1: x + text.length * 4, y: 0, h: 8 });
const line = (...c: [string, number][]) => ({ text: c.map((x) => x[0]).join(' '), x0: c[0][1], x1: 500, y: 0, h: 8, cells: c.map(([t, x]) => cell(t, x)) });
const page = (pageNo: number, lines: ReturnType<typeof line>[], section = 'OUR BUSINESS') => ({ pageNo, printedPage: null, width: 600, height: 800, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section });
const head = [line(['(₹ in lakhs)', 400]), line(['Particulars', 50], ['Fiscal 2025', 300], ['Fiscal 2024', 380], ['Fiscal 2023', 460])];
const ctxOf = (...pages: ReturnType<typeof page>[]) => newContext({ docId: 'd', fileName: 'd.pdf', docType: 'RHP' } as never, { pages, notes: [] } as never);
const got = (ctx: ReturnType<typeof ctxOf>) => Object.fromEntries(ctx.out.map((c) => [`${c.fieldKey}@${c.period}`, [c.value, c.confidence]]));
const assets = (a = '1,200.50', b = '900.25', c = '700.00') => line(['Total Assets', 50], [a, 300], [b, 380], [c, 460]);
const years = [line(['Revenue from operations', 50], ['2,000.00', 300], ['1,500.00', 380], ['1,000.00', 460]), line(['Finance costs', 50], ['20.00', 300], ['15.00', 380], ['10.00', 460]), line(['Total expenses', 50], ['1,800.00', 300], ['1,400.00', 380], ['950.00', 460]), line(['Total income', 50], ['2,010.00', 300], ['1,510.00', 380], ['1,005.00', 460])];

describe('rows found by their name', () => {
  it('names are compared without numbering, brackets and the word "restated"', () => {
    expect(rowName('IV. Restated Profit/(Loss) before tax (III-IV)')).toBe('profit loss before tax');
    expect(rowName('Net Cash (used in)/ generated from Operating Activities (A)')).toContain('net cash');
  });
  it('a figure two pages print is used; one printed once is left for a person to confirm', () => {
    const twice = ctxOf(page(10, [...head, ...years, assets()]), page(90, [...head, assets()]));
    fillFromRows(twice, null);
    expect(got(twice)['fin.totalAssets@FY2025']).toEqual([120050000, 0.9]);
    const once = ctxOf(page(10, [...head, ...years, assets()]));
    fillFromRows(once, null);
    expect(got(once)['fin.totalAssets@FY2024']).toEqual([90025000, 0.6]);
  });
  it('two different figures printed equally often are both left out', () => {
    const ctx = ctxOf(page(10, [...head, ...years, assets()]), page(90, [...head, assets('3,100.00', '2,900.00', '2,700.00')]));
    fillFromRows(ctx, null);
    expect(Object.keys(got(ctx)).some((k) => k.startsWith('fin.totalAssets'))).toBe(false);
  });
  it('a value already read is never touched, and a row that contradicts it is not used for other years', () => {
    const ctx = ctxOf(page(10, [...head, ...years, assets()]), page(90, [...head, assets()]));
    ctx.out.push({ fieldKey: 'fin.totalAssets', period: 'FY2025', value: 555000000, citation: { page: 1 } } as never);
    fillFromRows(ctx, null);
    expect(ctx.out.filter((c) => c.fieldKey === 'fin.totalAssets')).toHaveLength(1);
  });
  it('part-year columns, other measures and the industry chapter are not read', () => {
    const stub = [line(['(₹ in lakhs)', 400]), line(['Particulars', 50], ['Three months ended', 300], ['Fiscal 2025', 380], ['Fiscal 2024', 460]), line(['June 30, 2025', 300])];
    const found = findRows([page(5, [...stub, assets()]), page(6, [...head, line(['Profit before tax margin (%)', 50], ['10.00', 300], ['9.00', 380], ['8.00', 460])]), page(7, [...head, assets()], 'INDUSTRY OVERVIEW')] as never, null);
    expect([...(found.get('fin.totalAssets')?.get(2025) ?? [])].map((s) => [s.page.pageNo, s.value])).toEqual([[5, 90025000]]);
    expect(found.has('fin.pbt')).toBe(false);
  });
  it('the bare total that closes the assets, and the return on average net worth, are read', () => {
    const p = page(8, [...head, line(['Total (C = A+B)', 50], ['1,200.50', 300], ['900.25', 380], ['700.00', 460]), line(['EQUITY AND LIABILITIES', 50]), line(['Total (F)', 50], ['10.50', 300], ['9.25', 380], ['7.00', 460])]);
    const found = findRows([p, page(9, [...head, line(['Return on Average Net Worth (RoNW) (%)', 50], ['11.25%', 300], ['11.52%', 380], ['12.27%', 460])])] as never, null);
    expect(found.get('fin.totalAssets')?.get(2025)?.map((s) => s.value)).toEqual([120050000]);
    expect(found.get('val.ronw')?.get(2024)?.[0].value).toBe(11.52);
  });
  it('a balance sheet that runs onto the next page is read under the headings of the page before', () => {
    const first = page(81, [...head, ...years], 'SUMMARY OF FINANCIAL STATEMENTS');
    const next = page(82, [line(['Total current assets', 50], ['800.00', 300], ['600.00', 380], ['500.00', 460]), line(['TOTAL', 60], ['1,200.50', 300], ['900.25', 380], ['700.00', 460])], 'SUMMARY OF FINANCIAL STATEMENTS');
    expect(findRows([first, next] as never, null).get('fin.totalAssets')?.get(2023)?.[0].value).toBe(70000000);
    expect(findRows([first, { ...next, section: 'RISK FACTORS' }] as never, null).has('fin.totalAssets')).toBe(false);
  });
});

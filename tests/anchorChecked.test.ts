// The anchor allocation table read figure by figure, each row checked by arithmetic. The pages here
// are made up: a scanned letter with misread separators and garbled cells, a letter that prints
// its table twice, and a text letter the line reader cannot follow. No value from a real case.
//
// Allocation price 158; three investors: 1,00,000 + 24,000 + 1,24,000 = 2,48,000 shares.
//   amounts: 1,58,00,000  37,92,000  1,95,92,000  (total 3,91,84,000)
//   % of the anchor portion: 40.32  9.68  50.00

import { describe, expect, it } from 'vitest';
import { extractAnchor } from '../src/engine/extract/anchor';
import { readCheckedAllocations } from '../src/engine/extract/anchorChecked';
import { newContext } from '../src/engine/extract/common';
import { runCrossChecks } from '../src/engine/resolve/crossChecks';
import type { Candidate, FieldRecord, FieldValue, Line, ParsedDocument, ParsedPage, SourceDocument, TableValue } from '../src/engine/types';

/** A line of cells: [x, text] or [x, text, OCR confidence]; a cell is five points wide per character. */
function line(y: number, ...cells: ([number, string] | [number, string, number])[]): Line {
  const cs = cells.map(([x0, text, conf]) => ({ text, x0, x1: x0 + text.length * 5, y, h: 9, ...(conf !== undefined ? { conf } : {}) }));
  return { y, x0: cs[0].x0, x1: cs[cs.length - 1].x1, h: 9, text: cs.map((c) => c.text).join(' '), cells: cs };
}

function page(lines: Line[], pageNo: number, source: 'text' | 'ocr'): ParsedPage {
  return { pageNo, printedPage: null, width: 595, height: 842, lines, text: lines.map((l) => l.text).join('\n'), source, ocrConfidence: source === 'ocr' ? 80 : undefined, section: null };
}

const PRICE = 158;
const TOTAL = 248000;

/** One printed copy of the table, as a scan gives it: names wrapped over three lines, figures on the middle one. */
function scannedTable(top: number, nameConf: number, rows: { serial: string; name: [string, string, string]; shares: string; pct: string; amount: string }[], total: [string, string, string]): Line[] {
  const out: Line[] = [line(top, [90, 'Name of Anchor Investor', 90], [250, 'No. of Shares', 90], [320, '% of Portion', 90], [400, 'Bid Price', 90], [470, 'Amount (Rs.)', 90])];
  let y = top - 30;
  for (const r of rows) {
    out.push(line(y, [90, r.name[0], nameConf]));
    out.push(line(y - 10, [60, r.serial, 90], [90, r.name[1], nameConf], [250, r.shares, 85], [320, r.pct, 85], [400, 'Rs.', 90], [425, '158', 90], [470, r.amount, 85]));
    out.push(line(y - 20, [90, r.name[2], nameConf]));
    y -= 34;
  }
  out.push(line(y, [90, 'Total', 90], [250, total[0], 90], [320, total[1], 90], [470, total[2], 90]));
  return out;
}

const ROWS = [
  // separators read as full stops; the percentage garbled
  { serial: '1.', name: ['Alpha Hands Growth', 'Fund -', 'Alpha Scheme'] as [string, string, string], shares: '1.00.000', pct: '4O.32', amount: '1.58.00,000' },
  // the shares garbled: the row stands on its amount and percentage
  { serial: '2.', name: ['Beta Global Finance', 'Private', 'Limited'] as [string, string, string], shares: '2A,OOO', pct: '9.68%', amount: '37,92,000' },
  { serial: '3.', name: ['Gamma India Growth', 'Trust -', 'Gamma Fund'] as [string, string, string], shares: '1,24,000', pct: '50.00', amount: '1,95,92,000' },
];
const TOTAL_LINE: [string, string, string] = ['2,48,000', '100.00', '3,91,84,000'];

describe('anchor table checked by arithmetic', () => {
  it('reads a scanned table whose figures are misread or partly garbled', () => {
    const { table, partial } = readCheckedAllocations([page(scannedTable(700, 85, ROWS, TOTAL_LINE), 1, 'ocr')], PRICE, TOTAL);
    expect(partial).toBeNull();
    expect(table).not.toBeNull();
    expect(table!.rows.map((r) => [r.name, r.shares, r.pct, r.amount, r.basis])).toEqual([
      ['Alpha Hands Growth Fund - Alpha Scheme', 100000, 40.32, 15800000, 'shares-amount'],
      ['Beta Global Finance Private Limited', 24000, 9.68, 3792000, 'amount-pct'],
      ['Gamma India Growth Trust - Gamma Fund', 124000, 50, 19592000, 'all'],
    ]);
    expect(table!.total).toMatchObject({ shares: TOTAL, amount: 39184000 });
    expect(table!.scanned).toBe(true);
    expect(table!.doubts).toEqual([]);
    expect(table!.rows[0].nameConf).toBe(85);
  });

  it('states no table when a row cannot be checked, and says how far the checked rows go', () => {
    const garbled = ROWS.map((r, i) => (i === 1 ? { ...r, pct: '9.6S', amount: '37,9Z,000' } : r));
    const { table, partial } = readCheckedAllocations([page(scannedTable(700, 85, garbled, TOTAL_LINE), 1, 'ocr')], PRICE, TOTAL);
    expect(table).toBeNull();
    expect(partial).toEqual({ rows: 2, shares: 224000, pages: [1] });
  });

  it('rejects the table when a misread row passes its own check but breaks the total', () => {
    // the second amount misread as 24,010 x 158, which the printed 9.68% still allows (24,010 is
    // 9.6815% of the book): the row passes on its own, and only the total shows it is wrong
    const wrong = ROWS.map((r, i) => (i === 1 ? { ...r, amount: '37,93,580' } : r));
    const { table, partial } = readCheckedAllocations([page(scannedTable(700, 85, wrong, TOTAL_LINE), 1, 'ocr')], PRICE, TOTAL);
    expect(table).toBeNull();
    expect(partial).toBeNull();
  });

  it('uses the better read of two printed copies and compares the names of the other', () => {
    const copy1 = ROWS.map((r, i) => (i === 2 ? { ...r, name: ['Gamna India Growth', 'Trust -', 'Gamma Fund'] as [string, string, string] } : r));
    const { table } = readCheckedAllocations([page(scannedTable(700, 60, copy1, TOTAL_LINE), 1, 'ocr'), page(scannedTable(700, 92, ROWS, TOTAL_LINE), 2, 'ocr')], PRICE, TOTAL);
    expect(table).not.toBeNull();
    expect(table!.rows.every((r) => r.page.pageNo === 2)).toBe(true);
    expect(table!.rows[2].name).toBe('Gamma India Growth Trust - Gamma Fund');
    expect(table!.copies).toEqual([{ pages: [1], sameNames: 2, alikeNames: 1 }]);
  });

  it('takes the figures on a "Total" line as a total, so a sub-table cannot pass for the whole book', () => {
    // a mutual fund sub-table of the first two investors (half the book) with its own total line:
    // counted as a row, that total would make the sub-table add up to the whole allocation
    const lines = scannedTable(760, 85, ROWS, TOTAL_LINE);
    const sub = [
      line(520, [90, 'Name of the Mutual Fund scheme', 90], [250, 'No. of Shares', 90]),
      line(490, [60, '1.', 90], [90, 'Alpha Hands Growth Fund - Alpha Scheme', 85], [250, '1,00,000', 85], [320, '40.32', 85], [470, '1,58,00,000', 85]),
      line(476, [60, '2.', 90], [90, 'Beta Global Finance Private Limited', 85], [250, '24,000', 85], [320, '9.68', 85], [470, '37,92,000', 85]),
      line(462, [90, 'Total', 90], [250, '1,24,000', 90], [320, '50.00', 90], [470, '1,95,92,000', 90]),
    ];
    // a scan often sets the figures of a total line a little above its label, so they come first in reading order
    sub[3].cells.slice(1).forEach((c) => (c.y += 1.5));
    const { table } = readCheckedAllocations([page([...lines, ...sub], 1, 'ocr')], PRICE, TOTAL);
    expect(table).not.toBeNull();
    expect(table!.rows.map((r) => r.shares)).toEqual([100000, 24000, 124000]);
    expect(table!.doubts).toEqual([]);
    expect(table!.copies).toEqual([]);
  });

  it('fills the allocation table and the investor count for a text letter the line reader cannot follow', () => {
    // no percentage column and the price printed as "Rs. 158": the line reader finds no rows
    const lines: Line[] = [
      line(760, [60, 'The Board of Directors in their meeting held on October 29, 2026 has finalised the allocation of 2,48,000 Equity Shares']),
      line(748, [60, 'to the Anchor Investors at an Anchor Investor Allocation Price of Rs. 158 per Equity Share as follows:']),
      line(720, [60, 'Sr. No.'], [90, 'Name of Anchor Investor'], [250, 'No. of Shares'], [400, 'Bid Price'], [470, 'Amount (Rs.)']),
      line(700, [60, '1'], [90, 'Alpha Hands Growth Fund'], [250, '1,00,000'], [400, 'Rs. 158'], [470, '1,58,00,000']),
      line(686, [60, '2'], [90, 'Beta Global Finance'], [250, '24,000'], [400, 'Rs. 158'], [470, '37,92,000']),
      line(676, [90, 'Private Limited']),
      line(662, [60, '3'], [90, 'Gamma Growth Fund (Series'], [250, '1,24,000'], [400, 'Rs. 158'], [470, '1,95,92,000']),
      // the last line of a name can be a bare number: it is part of the name, not a serial number
      line(652, [90, '2)']),
      line(638, [90, 'Total'], [250, '2,48,000'], [470, '3,91,84,000']),
    ];
    const doc: SourceDocument = {
      docId: 'anchor', fileName: 'anchor.pdf', docType: 'ANCHOR_ALLOCATION', title: 'Anchor', versionLabel: '', versionDate: null, sourceOwner: '', confidentiality: 'PUBLIC', checksumSha256: '', sizeBytes: 0,
      mediaType: 'application/pdf', ingestedAt: '2026-10-29T18:00:00+05:30', ingestedBy: 'u', pageCount: 1, ocrPages: [], hierarchyRank: 1,
    };
    const parsed: ParsedDocument = { docId: 'anchor', pages: [page(lines, 1, 'text')], printedPageIndex: {}, sections: [], warnings: [] };
    const ctx = newContext(doc, parsed);
    extractAnchor(ctx);
    const get = (key: string) => ctx.out.filter((c) => c.fieldKey === key);
    const alloc = get('anchor.allocations');
    expect(alloc).toHaveLength(1);
    expect(alloc[0].confidence).toBe(0.93);
    expect((alloc[0].value as TableValue).rows).toEqual([
      [1, 'Alpha Hands Growth Fund', 'Not classified', 100000, 40.32, 158, 15800000],
      [2, 'Beta Global Finance Private Limited', 'Not classified', 24000, 9.68, 158, 3792000],
      [3, 'Gamma Growth Fund (Series 2)', 'Not classified', 124000, 50, 158, 19592000],
    ]);
    expect(get('anchor.investorCount').map((c) => c.value)).toEqual([3]);
    expect(get('anchor.amount').map((c) => c.value)).toEqual([39184000]);
  });
});

describe('a scanned letter read twice by OCR (WP8)', () => {
  // the second row's percentage and amount garbled in the first reading; the second reading of the
  // page gives them right. Boxes are where the scannedTable helper puts the cells.
  const garbled = ROWS.map((r, i) => (i === 1 ? { ...r, pct: '9.6S', amount: '37,9Z,000' } : r));
  const opening = [
    line(800, [60, 'The Board of Directors has finalised the allocation of 2,48,000 Equity Shares to the Anchor Investors at an']),
    line(788, [60, 'Anchor Investor Allocation Price of Rs. 158 per Equity Share as follows:']),
  ];
  const lines = [...opening, ...scannedTable(700, 85, garbled, TOTAL_LINE)];
  const second = (differ: { first: string; second: string; box: [number, number, number, number] }[]): ParsedPage => ({ ...page(lines, 1, 'ocr'), ocrReadings: { differ, agreed: [] } });
  // row 2's figures stand on the line at y = 700 - 30 - 34 - 10 = 626
  const RIGHT = [
    { first: '9.6S', second: '9.68', box: [321, 626, 339, 635] as [number, number, number, number] },
    { first: '37,9Z,000', second: '37,92,000', box: [471, 626, 514, 635] as [number, number, number, number] },
  ];
  const doc: SourceDocument = {
    docId: 'anchor', fileName: 'anchor.pdf', docType: 'ANCHOR_ALLOCATION', title: 'Anchor', versionLabel: '', versionDate: null, sourceOwner: '', confidentiality: 'PUBLIC', checksumSha256: '', sizeBytes: 0,
    mediaType: 'application/pdf', ingestedAt: '2026-10-29T18:00:00+05:30', ingestedBy: 'u', pageCount: 1, ocrPages: [1], hierarchyRank: 1,
  };
  const read = (p: ParsedPage) => {
    const ctx = newContext(doc, { docId: 'anchor', pages: [p], printedPageIndex: {}, sections: [], warnings: [] });
    extractAnchor(ctx);
    return (key: string) => ctx.out.filter((c) => c.fieldKey === key);
  };

  it('takes the table with the second reading\'s figures where the two readings differ, when only then the rows add up', () => {
    const get = read(second(RIGHT));
    expect(get('anchor.investorCount').map((c) => c.value)).toEqual([3]);
    const alloc = get('anchor.allocations')[0];
    expect((alloc.value as TableValue).rows.map((r) => r[3])).toEqual([100000, 24000, 124000]);
    expect(alloc.notes).toContain('Where the two OCR readings of the page give different figures, the figures are taken as the second reading gives them: only so do the rows agree through the price and add up to the total');
    // the page read once: no table, as before
    expect(read(page(lines, 1, 'ocr'))('anchor.investorCount')).toEqual([]);
  });

  it('takes nothing when the second reading\'s figures do not add up either', () => {
    const wrong = RIGHT.map((d, i) => (i === 1 ? { ...d, second: '37,93,580' } : d));
    expect(read(second(wrong))('anchor.investorCount')).toEqual([]);
    // a figure of the second reading placed outside the cell it disputes changes nothing
    const elsewhere = RIGHT.map((d) => ({ ...d, box: [d.box[0], 400, d.box[2], 409] as [number, number, number, number] }));
    expect(read(second(elsewhere))('anchor.investorCount')).toEqual([]);
  });
});

describe('cross-checks and figures worked out from other figures', () => {
  const cand = (key: string, value: number, derivedFrom?: string[]): Candidate =>
    ({ id: `d/${key}/0`, fieldKey: key, value, unit: 'INR', rawText: String(value), citation: { docId: 'd', fileName: 'letter.pdf', page: 1, excerpt: '' }, confidence: 0.9, method: derivedFrom ? 'derived-in-source' : 'table', hierarchyRank: 1, precision: 0.01, ...(derivedFrom ? { derivedFrom } : {}) }) as unknown as Candidate;
  const rec = (key: string, value: FieldValue, c: Candidate): FieldRecord =>
    ({ id: key, fieldKey: key, label: key, period: null, value, unit: 'INR', status: 'single-source', validation: { status: 'pass', messages: [] }, confidence: 0.9, primary: c, candidates: [c], setAside: [], notes: [] }) as unknown as FieldRecord;
  const periods = { annual: [], stub: [], latestAnnual: null };

  it('does not run a check that would only repeat the arithmetic a figure was worked out by', () => {
    const fields = {
      'anchor.amount': rec('anchor.amount', 39184000, cand('anchor.amount', 39184000, ['anchor.shares', 'anchor.price'])),
      'anchor.shares': rec('anchor.shares', TOTAL, cand('anchor.shares', TOTAL)),
      'anchor.price': rec('anchor.price', PRICE, cand('anchor.price', PRICE)),
    };
    const r = runCrossChecks(fields, periods).find((x) => x.id === 'anchor-amount')!;
    expect(r.status).toBe('skipped');
    expect(r.detail).toMatch(/worked out from the other figures of this check/);
    expect(fields['anchor.amount'].status).toBe('single-source');
  });

  it('runs it when the amount is printed', () => {
    const fields = {
      'anchor.amount': rec('anchor.amount', 39184000, cand('anchor.amount', 39184000)),
      'anchor.shares': rec('anchor.shares', TOTAL, cand('anchor.shares', TOTAL)),
      'anchor.price': rec('anchor.price', PRICE, cand('anchor.price', PRICE)),
    };
    const r = runCrossChecks(fields, periods).find((x) => x.id === 'anchor-amount')!;
    expect(r.status).toBe('pass');
    expect(fields['anchor.amount'].status).toBe('validated');
  });
});

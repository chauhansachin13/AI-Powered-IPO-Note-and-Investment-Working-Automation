// Rows of a scanned statement whose figures were read a little above or below their names, and column
// years that stand under a sentence naming years of its own. Made-up pages.

import { describe, expect, it } from 'vitest';
import { yearsOver } from '../src/engine/extract/rowFinder';
import { rejoinSplitRows } from '../src/engine/pdf/layout';
import type { Line } from '../src/engine/types';

const line = (y: number, ...c: [string, number][]): Line => {
  const cells = c.map(([text, x]) => ({ text, x0: x, x1: x + text.length * 4, y, h: 8 }));
  return { y, h: 8, x0: cells[0].x0, x1: cells[cells.length - 1].x1, text: c.map((x) => x[0]).join(' '), cells };
};
const texts = (l: Line[]) => l.map((x) => x.text);

describe('rows split by a scan', () => {
  it('puts figures back on the name they almost touch, not on the one above', () => {
    const page = [line(700, ['500.25', 300], ['400.50', 400]), line(697.8, ['I. Revenue', 60], ['20', 250]), line(688, ['8.35', 300], ['7.10', 400]), line(685.7, ['II. Other income', 60], ['21', 250]), line(674, ['IV. Expenses:', 60]), line(662, ['Costs', 60])];
    expect(texts(rejoinSplitRows(page))).toEqual(['I. Revenue 20 500.25 400.50', 'II. Other income 21 8.35 7.10', 'IV. Expenses:', 'Costs']);
    expect(rejoinSplitRows(rejoinSplitRows(page))).toEqual(rejoinSplitRows(page));
  });

  it('puts figures read just below their name back on it', () => {
    const page = [line(700, ['Total assets', 60]), line(697.5, ['500.25', 300], ['400.50', 400]), line(686, ['Equity', 60]), line(674, ['Other', 60])];
    expect(texts(rejoinSplitRows(page))[0]).toBe('Total assets 500.25 400.50');
  });

  it('leaves a whole row between two names, a row that has its figures, and figures under the name', () => {
    const between = [line(700, ['Cost of goods', 60]), line(694, ['500.25', 300], ['400.50', 400]), line(688, ['sold in the year', 60]), line(676, ['Other', 60])];
    const full = [line(700, ['500.25', 300], ['400.50', 400]), line(697.8, ['Revenue', 60], ['9.15', 300]), line(686, ['Other', 60]), line(674, ['More', 60])];
    const under = [line(700, ['500.25', 70], ['400.50', 400]), line(697.8, ['A long name of a row', 60]), line(686, ['Other', 60]), line(674, ['More', 60])];
    for (const p of [between, full, under]) expect(rejoinSplitRows(p)).toEqual(p);
  });
});

it('the years of a table are those of its headings, not of the sentence above them', () => {
  const page = [line(740, ['Cash flows for the years ended March 31, 2026, March 31, 2025 and March 31, 2024 are given below', 60]), line(728, ['Particulars', 60], ['31.03.2026', 290], ['31.03.2025', 390]), line(716, ['Net cash from operating activities', 60], ['590.16', 300], ['(257.15)', 400])];
  expect(yearsOver(page, 2, page[2].cells.slice(1))).toEqual([2026, 2025]);
});

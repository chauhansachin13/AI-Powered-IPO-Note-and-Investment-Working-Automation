/** The sections on directors, deviations and expected allotment, and the reader of the board. */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runCase, type CaseData } from '../src/engine/pipeline';
import { readDirectors, readUnderwriting, statedBoardSize } from '../src/engine/extract/management';
import type { Line, ParsedDocument } from '../src/engine/types';

const data = () => JSON.parse(fs.readFileSync('public/cases/tonbo/case.json', 'utf8')) as CaseData;
const table = (id: string, t: string) => runCase(data()).note.sections.find((s) => s.id === id)!.tables.find((x) => x.id === t)!;

/** a made-up chapter: a tab separates cells, at the places the columns of a board table stand */
function chapter(section: string, rows: string[]): ParsedDocument {
  const X = [90, 330, 400];
  const lines = rows.map((r, j): Line => {
    const y = 760 - j * 12;
    const cells = r.split('\t').map((c, k) => ({ text: c, x0: X[k], x1: X[k] + c.length * 4, y, h: 8 })).filter((c) => c.text);
    return { y, x0: cells[0].x0, x1: cells[cells.length - 1].x1, h: 8, text: cells.map((c) => c.text).join(' '), cells } as Line;
  });
  return { pages: [{ pageNo: 1, width: 595, height: 842, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section }], sections: [], warnings: [] } as unknown as ParsedDocument;
}

describe('the board of directors', () => {
  it('never takes a father for the director, and reads the number the document states', () => {
    const P = chapter('OUR MANAGEMENT', ['Our Board has two Directors.', 'Name, designation, DIN\tAge\tOther directorships', 'Asha Verma', 'D/o. Mohan Verma', 'Designation: Managing Director', 'DIN: 01234567', 'Occupation: Business\t47\tNil', 'Ravi Menon', 'S/o. Krishna Menon', 'Designation: Independent Director', 'DIN: 07654321', 'Occupation: Service\t61\tNil']);
    expect(readDirectors(P).map((d) => [d.name, d.designation, d.din, d.age])).toEqual([['Asha Verma', 'Managing Director', '01234567', 47], ['Ravi Menon', 'Independent Director', '07654321', 61]]);
    expect(statedBoardSize(P)).toBe(2);
  });
  it('reads a table that prints the DIN before the designation', () => {
    const P = chapter('OUR MANAGEMENT', ['Name, DIN, designation\tAge\tOther directorships', 'Asha Verma', 'DIN: 01234567', 'Designation: Managing Director', 'Occupation: Business\t47\tNil', 'Ravi Menon', 'DIN: 07654321', 'Designation: Independent Director', 'Occupation: Service\t61\tNil']);
    expect(readDirectors(P).map((d) => [d.name, d.designation, d.din])).toEqual([['Asha Verma', 'Managing Director', '01234567'], ['Ravi Menon', 'Independent Director', '07654321']]);
  });
  it('names no underwriter where the document leaves the table blank', () => {
    const u = readUnderwriting(chapter('GENERAL INFORMATION', ['Underwriting Agreement', 'Our Company will enter into an Underwriting Agreement with the Underwriters.', '(This portion has been intentionally left blank and will be filled in before filing of the Prospectus.)', 'Name of the Underwriter\tNumber of shares\tAmount', '[●]\t[●]\t[●]']))!;
    expect(u.rows).toEqual([]);
    expect(u.says).toMatch(/intentionally left blank/);
  });
});

describe('the note', () => {
  it('lists the directors with the page of each profile', () => {
    const t = table('management', 'directors');
    expect(t.rows).toHaveLength(9);
    expect(t.rows.every((r) => r.citations?.[0]?.page && r.citations[0].page >= 305 && r.citations[0].page <= 310)).toBe(true);
  });
  it('lists every failed check as a deviation, and no other', () => {
    const r = runCase(data());
    const t = r.note.sections.find((s) => s.id === 'deviations')!.tables[0];
    expect(t.rows.flatMap((x) => x.refs)).toEqual(r.policy.records.filter((x) => x.status === 'fail').map((x) => `rule:${x.ruleId}`));
  });
  it('works out the allotment from the bid alone', () => {
    const r = runCase(data());
    const shares = r.metrics.proposedShares.value!;
    const ten = table('allotment', 'expected-allotment').rows.find((x) => x.cells[0] === '10 times')!;
    expect(Number(ten.cells[1].replace(/,/g, ''))).toBe(Math.floor(shares / 10));
    expect(Number(ten.cells[2])).toBeCloseTo((Math.floor(shares / 10) * r.metrics.bidPrice.value!) / 1e7, 2);
  });
});

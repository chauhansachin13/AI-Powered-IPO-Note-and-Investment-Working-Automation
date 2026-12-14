/**
 * The SEBI summary of outstanding litigation, read as printed from made-up pages in two layouts.
 */
import { describe, expect, it } from 'vitest';
import { newContext } from '../src/engine/extract/common';
import { extractAbridged } from '../src/engine/extract/abridged';
import { readLitigationSummary } from '../src/engine/extract/litigation';
import type { Line, ParsedDocument, ParsedPage, SourceDocument, TableValue } from '../src/engine/types';

/** A line of text cells: [x, text] pairs; a cell is five points wide per character. */
function line(y: number, ...cells: [number, string][]): Line {
  const cs = cells.map(([x0, text]) => ({ text, x0, x1: x0 + text.length * 5, y, h: 8 }));
  return { y, x0: cs[0].x0, x1: cs[cs.length - 1].x1, h: 8, text: cs.map((c) => c.text).join(' '), cells: cs };
}

function page(pageNo: number, section: string | null, lines: Line[]): ParsedPage {
  return { pageNo, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section };
}

/** A row of figures under the columns of layout A */
const figuresA = (y: number, label: string, ...v: string[]) => line(y, [56, label], ...v.map((t, j): [number, string] => [[200, 250, 300, 360, 420, 480][j], t]));

/** Layout A: groups at the left, headings broken mid-word, labels that wrap, a footnote mark on its own line. */
const layoutA = page(14, null, [
  line(740, [36, '12. Summary table of outstanding litigations']),
  line(720, [56, 'A summary of outstanding litigation proceedings involving our Company, Promoters and Key Managerial Personnel is provided below:']),
  line(700, [56, 'Category of'], [190, 'Crimina'], [245, 'Tax'], [290, 'Statutory or'], [350, 'Disciplinary'], [410, 'Material'], [470, 'Aggregate']),
  line(690, [56, 'entities'], [200, 'l'], [240, 'proceed'], [292, 'regulatory'], [352, 'actions by'], [412, 'civil'], [472, 'amount']),
  line(680, [190, 'proceedings'], [242, 'ings'], [290, 'actions'], [350, 'SEBI'], [405, 'litigations'], [468, '(₹ in lakhs)']),
  line(665, [56, 'Company']),
  figuresA(655, 'By our Company', 'Nil', 'NA', 'NA', 'NA', '2', '13.85'),
  figuresA(645, 'Against our', '3', '11', 'Nil', 'NA', '1', '1,207.46'),
  line(637, [56, 'Company']),
  line(627, [56, 'Promoters']),
  figuresA(617, 'By our Promoters', 'Nil', 'NA', 'NA', 'NA', 'Nil', 'Nil'),
  figuresA(607, 'Against our Promoters', 'Nil', '2', 'Nil', 'Nil', 'Nil', '36.19'),
  line(599, [482, '(4)']),
  line(589, [56, 'Key Managerial Personnel']),
  figuresA(579, 'By our Key Managerial', 'Nil', 'NA', 'NA', 'NA', 'NA', 'Nil'),
  line(571, [56, 'Personnel']),
  figuresA(561, 'Against our Key Managerial', '1', 'NA', 'Nil', 'NA', 'NA', 'Nil'),
  line(553, [56, 'Personnel']),
  line(543, [56, 'Senior Management Personnel']),
  figuresA(533, 'By the SMP', 'Nil', 'NA', 'NA', 'NA', 'NA', 'Nil'),
  figuresA(523, 'Against the SMP', 'Nil', 'NA', 'Nil'),
  line(505, [56, '* To the extent quantifiable.']),
  line(495, [56, 'Further, there are no pending litigation proceedings involving our Group Companies which may have a material impact.']),
]);

/** A row of figures under the columns of layout B */
const figuresB = (y: number, label: string, ...v: string[]) => line(y, [60, label], ...v.map((t, j): [number, string] => [[210, 260, 320, 390, 460][j], t]));
const headingsB = (top: number) => [
  line(top, [70, 'Name of Entity'], [195, 'Criminal'], [255, 'Tax'], [305, 'Statutory or'], [375, 'Material civil'], [445, 'Aggregate amount']),
  line(top - 10, [190, 'proceedings'], [245, 'proceedings'], [305, 'regulatory'], [380, 'litigation'], [445, 'involved (₹ in million)']),
];

/** Layout B: in "Risk Factors", groups centred over the table, a label broken by the page, the headings printed again. */
const layoutB = [
  page(30, 'RISK FACTORS', [
    line(760, [72, 'A summary of outstanding litigation proceedings involving our Company, Directors and Subsidiaries, as disclosed in']),
    line(749, [72, '402, is set out below:']),
    ...headingsB(730),
    line(705, [260, 'Company']),
    figuresB(695, 'By our Company', '17', 'NA', 'NA', '3', '96.40'),
    figuresB(685, 'Against our Company', '4', '9', '1', 'Nil', '312.07'),
    line(675, [258, 'Directors']),
    figuresB(665, 'By our Directors', 'Nil', 'NA', 'NA', 'Nil', 'Nil'),
    figuresB(655, 'Against our Directors', '2', 'Nil', 'Nil', 'Nil', '4.37'),
    line(645, [255, 'Subsidiaries']),
    figuresB(635, 'By our', 'Nil', 'NA', 'NA', 'Nil', 'Nil'),
    line(40, [300, '30']),
  ]),
  page(31, 'RISK FACTORS', [
    ...headingsB(760),
    line(735, [60, 'Subsidiaries']),
    figuresB(725, 'Against our Subsidiaries', 'Nil', '1', 'Nil', 'Nil', '7.92'),
    line(705, [72, 'Note: The amounts involved are stated to the extent quantifiable.']),
  ]),
];

describe('the summary of outstanding litigation', () => {
  it('is read as printed: headings mended, labels joined, the groups named where a label does not name its party', () => {
    const t = readLitigationSummary([layoutA])!;
    expect(t.columns).toEqual(['Category of entities', 'Criminal proceedings', 'Tax proceedings', 'Statutory or regulatory actions', 'Disciplinary actions by SEBI', 'Material civil litigations', 'Aggregate amount (₹ in lakhs)']);
    expect(t.rows).toEqual([
      ['By our Company', 'Nil', 'NA', 'NA', 'NA', '2', '13.85'],
      ['Against our Company', '3', '11', 'Nil', 'NA', '1', '1,207.46'],
      ['By our Promoters', 'Nil', 'NA', 'NA', 'NA', 'Nil', 'Nil'],
      ['Against our Promoters', 'Nil', '2', 'Nil', 'Nil', 'Nil', '36.19'],
      ['By our Key Managerial Personnel', 'Nil', 'NA', 'NA', 'NA', 'NA', 'Nil'],
      ['Against our Key Managerial Personnel', '1', 'NA', 'Nil', 'NA', 'NA', 'Nil'],
      ['Senior Management Personnel: By the SMP', 'Nil', 'NA', 'NA', 'NA', 'NA', 'Nil'],
      ['Senior Management Personnel: Against the SMP', 'Nil', 'NA', 'Nil', '', '', ''],
    ]);
    // a row that prints fewer figures than the table has columns is shown with its blanks, and said
    expect(t.doubts).toEqual(['Row "Against the SMP" on page 14 prints 3 figures, not 6: the blank cells are left blank']);
  });

  it('runs onto the next page under its headings printed again, and the intro sentence is not a heading', () => {
    const t = readLitigationSummary(layoutB)!;
    expect(t.columns).toEqual(['Name of Entity', 'Criminal proceedings', 'Tax proceedings', 'Statutory or regulatory', 'Material civil litigation', 'Aggregate amount involved (₹ in million)']);
    expect(t.rows).toEqual([
      ['By our Company', '17', 'NA', 'NA', '3', '96.40'],
      ['Against our Company', '4', '9', '1', 'Nil', '312.07'],
      ['By our Directors', 'Nil', 'NA', 'NA', 'Nil', 'Nil'],
      ['Against our Directors', '2', 'Nil', 'Nil', 'Nil', '4.37'],
      ['By our Subsidiaries', 'Nil', 'NA', 'NA', 'Nil', 'Nil'],
      ['Against our Subsidiaries', 'Nil', '1', 'Nil', 'Nil', '7.92'],
    ]);
    expect(t.pages.map((p) => p.pageNo)).toEqual([30, 31]);
    expect(t.doubts).toEqual([]);
  });

  it('is not read from a page that only refers to it', () => {
    const p = page(55, 'RISK FACTORS', [
      line(700, [72, 'For a summary of outstanding litigation involving our Company, see page 402.']),
      line(690, [72, 'Our Company is party to 3 tax cases and 1 civil case, as set out in that chapter.']),
    ]);
    expect(readLitigationSummary([p])).toBeNull();
  });

  it('is a table field of the abridged prospectus, cited to its page, with what to check', () => {
    const doc: SourceDocument = {
      docId: 'ap', fileName: 'abridged.pdf', docType: 'ABRIDGED_PROSPECTUS', title: 'Abridged prospectus', versionLabel: '', versionDate: null, sourceOwner: '', confidentiality: 'PUBLIC', checksumSha256: '', sizeBytes: 0,
      mediaType: 'application/pdf', ingestedAt: '2026-10-14T10:00:00+05:30', ingestedBy: 'u', pageCount: 1, ocrPages: [], hierarchyRank: 2,
    };
    const parsed: ParsedDocument = { docId: 'ap', pages: [layoutA], printedPageIndex: {}, sections: [], warnings: [] };
    const ctx = newContext(doc, parsed);
    extractAbridged(ctx);
    const c = ctx.out.find((x) => x.fieldKey === 'risk.litigationSummary')!;
    expect((c.value as TableValue).rows).toHaveLength(8);
    expect(c.citation).toMatchObject({ docId: 'ap', page: 14, locator: 'Abridged prospectus: summary of outstanding litigation' });
    // the short row leaves the reading to be checked
    expect(c.confidence).toBeLessThan(0.7);
    expect(c.notes).toContain('Row "Against the SMP" on page 14 prints 3 figures, not 6: the blank cells are left blank');
  });
});

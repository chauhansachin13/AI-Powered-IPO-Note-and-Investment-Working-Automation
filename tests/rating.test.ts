/**
 * The rating rationale reader, on made-up releases written in the wording of each agency, and its
 * reconciliation with the rating the prospectus gives.
 */
import { describe, expect, it } from 'vitest';
import { add, newContext } from '../src/engine/extract/common';
import { extractDocument } from '../src/engine/extract';
import { DEFAULT_PARAMS } from '../src/engine/params';
import { runCase } from '../src/engine/pipeline';
import type { Line, ParsedDocument, ParsedPage, SourceDocument } from '../src/engine/types';

/** A line of text cells: [x, text] pairs; a cell is five points wide per character. */
function line(y: number, ...cells: [number, string][]): Line {
  const cs = cells.map(([x0, text]) => ({ text, x0, x1: x0 + text.length * 5, y, h: 9 }));
  return { y, x0: cs[0].x0, x1: cs[cs.length - 1].x1, h: 9, text: cs.map((c) => c.text).join(' '), cells: cs };
}

/** A page of rows, each a list of [x, text] cells, from the top down. */
function page(pageNo: number, rows: [number, string][][]): ParsedPage {
  const lines = rows.map((r, i) => line(760 - 14 * i, ...r));
  return { pageNo, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section: null };
}

function rationale(pages: [number, string][][][], docId = 'rr') {
  const doc: SourceDocument = {
    docId, fileName: `${docId}.pdf`, docType: 'RATING_RATIONALE', title: 'Rating rationale', versionLabel: '', versionDate: null, sourceOwner: 'Rating agency', confidentiality: 'PUBLIC', checksumSha256: '', sizeBytes: 0,
    mediaType: 'application/pdf', ingestedAt: '2026-11-20T10:00:00+05:30', ingestedBy: 'u', pageCount: pages.length, ocrPages: [], hierarchyRank: 2,
  };
  const parsed: ParsedDocument = { docId, pages: pages.map((p, i) => page(i + 1, p)), printedPageIndex: {}, sections: [], warnings: [] };
  return { doc, ctx: extractDocument(doc, parsed) };
}

/** The values read, by field. */
const read = (r: ReturnType<typeof rationale>) => Object.fromEntries(r.ctx.out.map((c) => [c.fieldKey, c.value]));

const ABOUT = (name: string): [number, string][][] => [[[72, `About ${name}`]], [[72, 'The agency rates bank loans, debentures and commercial paper of companies across sectors.']]];

describe('a rating rationale', () => {
  it('of CRISIL: the rating action table, the instrument from its first sentence', () => {
    const r = rationale([
      [
        [[72, 'Rating Rationale']],
        [[72, 'November 17, 2026 | Mumbai']],
        [[72, 'Harbourline Controls Limited']],
        [[72, 'Ratings Reaffirmed']],
        [[72, 'Total Bank Loan Facilities Rated'], [330, 'Rs.185 Crore']],
        [[72, 'Long Term Rating'], [330, 'CRISIL A-/Stable (Reaffirmed)']],
        [[72, 'Short Term Rating'], [330, 'CRISIL A2+ (Reaffirmed)']],
        [[72, 'CRISIL Ratings has reaffirmed its ‘CRISIL A-/Stable/CRISIL A2+’ ratings on the bank facilities of Harbourline Controls Limited.']],
      ],
      ABOUT('CRISIL Ratings Limited'),
    ]);
    expect(read(r)).toEqual({
      'rating.longTerm': 'A-', 'rating.outlook': 'Stable', 'rating.instrument': 'bank facilities', 'rating.shortTerm': 'A2+',
      'rating.agency': 'CRISIL Ratings Limited', 'rating.date': '2026-11-17',
    });
    const lt = r.ctx.out.find((c) => c.fieldKey === 'rating.longTerm')!;
    expect(lt.citation).toMatchObject({ docId: 'rr', page: 1, locator: 'Rating rationale: rating action' });
    expect(lt.confidence).toBe(0.9);
  });

  it('of ICRA: the rating an upgrade was made from is left out', () => {
    const r = rationale([
      [
        [[72, 'November 9, 2026']],
        [[72, 'Harbourline Controls Limited: Long-term rating upgraded; short-term rating reaffirmed']],
        [[72, 'Summary of rating action']],
        [[72, 'Instrument*'], [250, 'Previous Rated Amount'], [370, 'Current Rated Amount'], [470, 'Rating Action']],
        [[72, 'Long-term – Fund-based – Term loan'], [270, '64.00'], [390, '58.50'], [470, '[ICRA]BBB+ (Positive); upgraded from [ICRA]BBB (Stable)']],
        [[72, 'Short-term – Non-fund based'], [270, '22.00'], [390, '22.00'], [470, '[ICRA]A2; reaffirmed']],
      ],
      ABOUT('ICRA Limited'),
    ]);
    expect(read(r)).toEqual({
      'rating.longTerm': 'BBB+', 'rating.outlook': 'Positive', 'rating.instrument': 'Long-term – Fund-based – Term loan', 'rating.shortTerm': 'A2',
      'rating.agency': 'ICRA Limited', 'rating.date': '2026-11-09',
    });
    expect(r.ctx.out.find((c) => c.fieldKey === 'rating.longTerm')!.notes).toEqual(['Left out as not the current rating: [ICRA]BBB (Stable) on page 1 (a previous rating)']);
  });

  it('of CARE: the outlook after a semicolon', () => {
    const r = rationale([
      [
        [[72, 'Press Release']],
        [[72, 'Harbourline Controls Limited']],
        [[72, 'October 28, 2026']],
        [[72, 'Facilities/Instruments'], [250, 'Amount (₹ crore)'], [350, 'Rating'], [470, 'Rating Action']],
        [[72, 'Long Term Bank Facilities'], [260, '143.85'], [350, 'CARE A; Stable'], [470, 'Reaffirmed']],
        [[72, 'Short Term Bank Facilities'], [260, '37.80'], [350, 'CARE A1'], [470, 'Reaffirmed']],
      ],
      ABOUT('CARE Ratings Limited'),
    ]);
    expect(read(r)).toEqual({
      'rating.longTerm': 'A', 'rating.outlook': 'Stable', 'rating.instrument': 'Long Term Bank Facilities', 'rating.shortTerm': 'A1',
      'rating.agency': 'CARE Ratings Limited', 'rating.date': '2026-10-28',
    });
  });

  it('of India Ratings: the headline without its outlook is the same rating as the table', () => {
    const r = rationale([
      [
        [[72, 'India Ratings Affirms Harbourline Controls at ‘IND A-’; Outlook Stable']],
        [[72, '12 OCT 2026']],
        [[72, 'India Ratings and Research (Ind-Ra) has affirmed Harbourline Controls Limited’s Long-Term Issuer Rating at ‘IND A-’. The Outlook is Stable.']],
        [[72, 'Instrument Type'], [200, 'Maturity Date'], [300, 'Size of Issue'], [420, 'Rating/Outlook'], [510, 'Rating Action']],
        [[72, 'Term loan'], [200, 'March 2031'], [300, 'INR 410'], [420, 'IND A-/Stable'], [510, 'Affirmed']],
        [[72, 'The ratings are based on the consolidated profile; this release follows the IND AS accounts of the company.']],
      ],
    ]);
    expect(read(r)).toEqual({
      'rating.longTerm': 'A-', 'rating.outlook': 'Stable', 'rating.instrument': 'Term loan', 'rating.agency': 'India Ratings and Research', 'rating.date': '2026-10-12',
    });
    expect(r.ctx.out.find((c) => c.fieldKey === 'rating.longTerm')!.confidence).toBe(0.9);
  });

  it('of Acuité: the outlook in a cell of its own', () => {
    const r = rationale([
      [
        [[72, 'Press Release']],
        [[72, 'HARBOURLINE CONTROLS LIMITED']],
        [[72, 'September 30, 2026']],
        [[72, 'Product'], [180, 'Quantum (Rs. Cr)'], [300, 'Long Term Rating'], [440, 'Short Term Rating']],
        [[72, 'Bank Loan Ratings'], [190, '46.25'], [300, 'ACUITE BBB+ | Stable | Reaffirmed'], [470, '-']],
        [[72, 'Bank Loan Ratings'], [190, '12.35'], [300, '-'], [440, 'ACUITE A2 | Reaffirmed']],
        [[72, 'Acuité has reaffirmed its long-term rating of ‘ACUITE BBB+’ (read as ACUITE triple B plus) and its short-term rating of ‘ACUITE A2’ on the bank facilities. The outlook is ‘Stable’.']],
      ],
      ABOUT('Acuité Ratings & Research Limited'),
    ]);
    expect(read(r)).toEqual({
      'rating.longTerm': 'BBB+', 'rating.outlook': 'Stable', 'rating.instrument': 'Bank Loan Ratings', 'rating.shortTerm': 'A2',
      'rating.agency': 'Acuité Ratings & Research Limited', 'rating.date': '2026-09-30',
    });
  });

  it('of Infomerics: the column of previous ratings is left out', () => {
    const r = rationale([
      [
        [[72, 'Press Release']],
        [[72, 'Harbourline Controls Limited']],
        [[72, 'August 21, 2026']],
        [[72, 'Facilities'], [180, 'Amount (Rs. crore)'], [270, 'Current Ratings'], [400, 'Previous Ratings'], [500, 'Rating Action']],
        [[72, 'Long Term Bank Facilities'], [190, '75.40'], [270, 'IVR BBB+/ Stable'], [400, 'IVR BBB/ Stable'], [500, 'Upgraded']],
        [[72, 'Short Term Bank Facilities'], [190, '9.60'], [270, 'IVR A2'], [400, 'IVR A3+'], [500, 'Upgraded']],
      ],
      ABOUT('Infomerics Valuation and Rating Limited'),
    ]);
    expect(read(r)).toEqual({
      'rating.longTerm': 'BBB+', 'rating.outlook': 'Stable', 'rating.instrument': 'Long Term Bank Facilities', 'rating.shortTerm': 'A2',
      'rating.agency': 'Infomerics Valuation and Rating Limited', 'rating.date': '2026-08-21',
    });
  });

  it('of Brickwork: "Previous" before "Present"', () => {
    const r = rationale([
      [
        [[72, 'Rating Rationale']],
        [[72, 'Harbourline Controls Limited']],
        [[72, '14 Jul 2026']],
        [[72, 'Facilities'], [190, 'Amount (₹ Cr)'], [280, 'Previous'], [400, 'Present']],
        [[72, 'Fund Based - Cash Credit'], [200, '33.70'], [280, 'BWR BB+/Stable'], [400, 'BWR BBB-/Stable Upgraded']],
      ],
      ABOUT('Brickwork Ratings India Private Limited'),
    ]);
    expect(read(r)).toEqual({
      'rating.longTerm': 'BBB-', 'rating.outlook': 'Stable', 'rating.instrument': 'Fund Based - Cash Credit',
      'rating.agency': 'Brickwork Ratings India Private Limited', 'rating.date': '2026-07-14',
    });
  });

  it('with two current long-term grades: the first is read for review, never settled', () => {
    const r = rationale([
      [
        [[72, 'November 2, 2026']],
        [[72, 'Instrument*'], [250, 'Previous Rated Amount'], [370, 'Current Rated Amount'], [470, 'Rating Action']],
        [[72, 'Long-term – Fund-based – Term loan'], [270, '41.65'], [390, '41.65'], [470, '[ICRA]A (Stable); reaffirmed']],
        [[72, 'Non-convertible debentures'], [270, '-'], [390, '26.15'], [470, '[ICRA]A+ (Stable); assigned']],
      ],
    ]);
    const lt = r.ctx.out.find((c) => c.fieldKey === 'rating.longTerm')!;
    expect(lt.value).toBe('A');
    expect(lt.confidence).toBeLessThan(0.7);
    expect(lt.notes).toEqual([
      'The release gives 2 current long-term ratings: A (Stable) for Long-term – Fund-based – Term loan on page 1; A+ (Stable) for Non-convertible debentures on page 1. Read here: the first in the rating action table. Check which one the note should carry.',
    ]);
  });

  it('with no rating of a known agency: nothing is read, and the document says so', () => {
    const r = rationale([[[[72, 'Press Release']], [[72, 'The company has been assigned a rating by an agency.']]]]);
    expect(r.ctx.out).toEqual([]);
    expect(r.ctx.notes[0]).toMatch(/^No rating of CRISIL, ICRA, CARE, India Ratings, Acuité, Infomerics or Brickwork was found/);
  });
});

describe('the rating of the rationale and of the prospectus', () => {
  /** A case of a prospectus that gives a rating, and the agency's release. */
  function both(rhpGrade: string, released = 'October 8, 2026', rated = 'CARE A; Stable') {
    const rhpDoc: SourceDocument = {
      docId: 'rhp', fileName: 'rhp.pdf', docType: 'RHP', title: 'RHP', versionLabel: '', versionDate: null, sourceOwner: 'Issuer', confidentiality: 'PUBLIC', checksumSha256: '', sizeBytes: 0,
      mediaType: 'application/pdf', ingestedAt: '2026-11-20T10:00:00+05:30', ingestedBy: 'u', pageCount: 1, ocrPages: [], hierarchyRank: 1,
    };
    const p = page(240, [[[72, `Our Company has been rated CARE ${rhpGrade}; Stable by CARE Ratings Limited for its long term bank facilities.`]]]);
    const rhp = newContext(rhpDoc, { docId: 'rhp', pages: [p], printedPageIndex: {}, sections: [], warnings: [] });
    for (const [k, v] of [['rating.longTerm', rhpGrade], ['rating.outlook', 'Stable'], ['rating.agency', 'CARE Ratings Limited']])
      add(rhp, k, v, { raw: p.lines[0].text, page: p, excerpt: p.lines[0].text, confidence: 0.85, method: 'pattern' });
    const rr = rationale([
      [
        [[72, released]],
        [[72, 'Facilities/Instruments'], [250, 'Amount (₹ crore)'], [350, 'Rating'], [470, 'Rating Action']],
        [[72, 'Long Term Bank Facilities'], [260, '143.85'], [350, rated], [470, 'Reaffirmed']],
      ],
      ABOUT('CARE Ratings Limited'),
    ]);
    return runCase({
      caseId: 'made-up', title: 'Made-up case', createdAt: '2026-11-20T10:00:00+05:30', createdBy: 'u', docs: [rhpDoc, rr.doc],
      candidates: [...rhp.out, ...rr.ctx.out], docNotes: {}, fieldNotes: {}, baseParams: DEFAULT_PARAMS, events: [],
    });
  }

  it('agree: the rating is confirmed by an independent source', () => {
    const r = both('A');
    expect(r.fields['rating.longTerm']).toMatchObject({ value: 'A', status: 'validated', agreement: 'independent' });
    expect(r.fields['rating.agency']).toMatchObject({ value: 'CARE Ratings Limited', status: 'validated' });
  });

  it('differ: both are shown for a person to settle, nothing is picked', () => {
    const r = both('A-');
    const f = r.fields['rating.longTerm'];
    expect(f.status).toBe('conflict');
    expect(f.conflict!.values.map((v) => v.value).sort()).toEqual(['A', 'A-']);
  });

  it('a credit enhancement rating is not the issuer\'s own: the two stand apart for a person to settle', () => {
    const r = both('A', 'October 8, 2026', 'CARE A (CE); Stable');
    const f = r.fields['rating.longTerm'];
    expect(f.status).toBe('conflict');
    expect(f.conflict!.values.map((v) => v.value).sort()).toEqual(['A', 'A (CE)']);
  });

  it('a release dated after the appraisal date is set aside: it was not known on the day', () => {
    const r = both('A', 'October 21, 2026');
    expect(r.docs.find((d) => d.docId === 'rr')!.versionDate).toBe('2026-10-21');
    const f = r.fields['rating.longTerm'];
    expect(f.agreement).not.toBe('independent');
    expect((f.setAside ?? []).filter((x) => x.reason === 'post-dated')).toHaveLength(1);
  });
});

describe('a rating rationale, in the wordings that once misled the reader', () => {
  const table = (...rows: [number, string][][]) =>
    rationale([[[[72, 'November 9, 2026']], [[72, 'Summary of rating action']], [[72, 'Instrument'], [270, 'Rated Amount'], [400, 'Rating Action']], ...rows], ABOUT('ICRA Limited')]);
  const lt = (r: ReturnType<typeof rationale>) => r.ctx.out.find((c) => c.fieldKey === 'rating.longTerm')!;

  it('"revised from X to Y": Y is the current rating', () => {
    const r = table([[72, 'Long-term – Term loan'], [280, '47.20'], [400, 'Revised from [ICRA]BBB (Stable) to [ICRA]BBB+ (Positive)']]);
    expect(read(r)['rating.longTerm']).toBe('BBB+');
    expect(read(r)['rating.outlook']).toBe('Positive');
    expect(lt(r).notes).toEqual(['Left out as not the current rating: [ICRA]BBB (Stable) on page 1 (a previous rating)']);
  });

  it('a previous rating named with linking words ("revised from a rating of", "earlier at") is left out', () => {
    const r = table([[72, 'Long-term – Term loan'], [280, '47.20'], [400, '[ICRA]A- (Stable); revised from a rating of [ICRA]BBB+ (Stable)']]);
    expect(read(r)['rating.longTerm']).toBe('A-');
    expect(lt(r).confidence).toBe(0.9);
    expect(lt(r).notes).toEqual(['Left out as not the current rating: [ICRA]BBB+ (Stable) on page 1 (a previous rating)']);
    const e = table([[72, 'Long-term – Term loan'], [280, '47.20'], [400, '[ICRA]A- (Stable); earlier at [ICRA]BBB+ (Stable)']]);
    expect(lt(e).notes).toEqual(['Left out as not the current rating: [ICRA]BBB+ (Stable) on page 1 (a previous rating)']);
    // never across a comma or a semicolon: there the words speak of another rating
    const s = table([[72, 'Long-term – Term loan'], [280, '47.20'], [400, 'In supersession of the previous rating, the rating is [ICRA]A- (Stable)']]);
    expect(read(s)['rating.longTerm']).toBe('A-');
    expect(lt(s).notes).toEqual([]);
  });

  it('"from" in the name of the instrument is not a previous rating', () => {
    // no amount between the name and the rating: the old reader took "from" for the rating's
    const r = table([[72, 'Term loan (enhanced from ₹ 36 crore)'], [400, '[ICRA]A- (Stable); assigned']]);
    expect(read(r)['rating.longTerm']).toBe('A-');
    expect(lt(r).notes).toEqual([]);
  });

  it('the sign of a rating watch: read with the legend the release prints', () => {
    const r = rationale([
      [[[72, 'November 9, 2026']], [[72, 'Instrument'], [270, 'Rated Amount'], [400, 'Rating Action']], [[72, 'Long-term – Term loan'], [280, '47.20'], [400, '[ICRA]A+&; placed on rating watch']], [[72, '&: Rating Watch with Positive Implications']]],
      ABOUT('ICRA Limited'),
    ]);
    expect(read(r)['rating.longTerm']).toBe('A+');
    expect(read(r)['rating.outlook']).toMatch(/^Rating Watch [Ww]ith Positive Implications$/);
    expect(lt(r).confidence).toBe(0.9);
  });

  it('the sign of a rating watch without a legend: no outlook is read, and the doubt is said', () => {
    const r = table([[72, 'Long-term – Term loan'], [280, '47.20'], [400, '[ICRA]A+@; placed on rating watch']]);
    expect(read(r)['rating.longTerm']).toBe('A+');
    expect(read(r)['rating.outlook']).toBeUndefined();
    expect(lt(r).confidence).toBeLessThan(0.7);
    expect((lt(r).notes ?? []).join(' ')).toContain('The grade carries the sign "@", which marks a rating watch');
  });

  it('a credit enhancement rating keeps its suffix and says what it rests on', () => {
    const r = table([[72, 'Non-convertible debentures'], [280, '63.75'], [400, '[ICRA]AA(CE) (Stable); reaffirmed']]);
    expect(read(r)['rating.longTerm']).toBe('AA (CE)');
    expect(read(r)['rating.outlook']).toBe('Stable');
    expect(lt(r).confidence).toBeLessThan(0.9);
    expect((lt(r).notes ?? []).join(' ')).toContain('credit enhancement (CE)');
  });
});

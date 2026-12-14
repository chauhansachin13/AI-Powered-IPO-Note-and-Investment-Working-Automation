/**
 * Readers that left a standard section of the note short on IPOs they had not seen before: the
 * description of the business, and the shares the promoters sell in the offer for sale. The pages
 * here are made up.
 */
import { describe, expect, it } from 'vitest';
import { computeMetrics } from '../src/engine/calc/metrics';
import { newContext } from '../src/engine/extract/common';
import { extractPriceBandAd } from '../src/engine/extract/priceBandAd';
import { extractRhp } from '../src/engine/extract/rhp';
import { readCoverSellers } from '../src/engine/extract/sellers';
import { DEFAULT_PARAMS } from '../src/engine/params';
import type { FieldRecord, FieldValue, Line, ParsedDocument, ParsedPage, SourceDocument, TableValue, Unit } from '../src/engine/types';

/** A line of text cells: [x, text] pairs; a cell is five points wide per character. */
function line(y: number, ...cells: [number, string][]): Line {
  const cs = cells.map(([x0, text]) => ({ text, x0, x1: x0 + text.length * 5, y, h: 9 }));
  return { y, x0: cs[0].x0, x1: cs[cs.length - 1].x1, h: 9, text: cs.map((c) => c.text).join(' '), cells: cs };
}

function page(lines: Line[], pageNo = 1, section: string | null = null): ParsedPage {
  return { pageNo, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section };
}

function document(pages: ParsedPage[], docType: SourceDocument['docType'] = 'RHP') {
  const doc: SourceDocument = {
    docId: 'doc', fileName: 'doc.pdf', docType, title: 'Document', versionLabel: '', versionDate: null, sourceOwner: '', confidentiality: 'PUBLIC', checksumSha256: '', sizeBytes: 0,
    mediaType: 'application/pdf', ingestedAt: '2026-10-14T10:00:00+05:30', ingestedBy: 'u', pageCount: pages.length, ocrPages: [], hierarchyRank: 1,
  };
  const parsed: ParsedDocument = { docId: 'doc', pages, printedPageIndex: {}, sections: [], warnings: [] };
  return newContext(doc, parsed);
}

type Ctx = ReturnType<typeof document>;
const values = (ctx: Ctx, key: string) => ctx.out.filter((c) => c.fieldKey === key).map((c) => c.value);
/** A figure cell that ends at the given right edge, as figures in a column do. */
const fig = (right: number, text: string): [number, string] => [right - text.length * 5, text];

describe('business description', () => {
  const business = (...sentences: string[]) => {
    const ctx = document([page([line(700, [72, 'OUR BUSINESS']), line(680, [72, 'Overview']), ...sentences.map((s, i) => line(668 - 12 * i, [72, s]))], 190, 'OUR BUSINESS')]);
    extractRhp(ctx);
    return values(ctx, 'issuer.business');
  };

  it('takes the sentence that says what the company is engaged in, not one that says what it believes', () => {
    expect(
      business(
        'We believe that we are a strong name in the market for kitchen goods in the north of India.',
        'We are engaged in the business of making steel kitchen goods for homes and hotels.',
      ),
    ).toEqual(['We are engaged in the business of making steel kitchen goods for homes and hotels.']);
  });

  it('takes a sentence that follows a heading, and prefers the one that says what the company is', () => {
    expect(business('We are a maker of steel kitchen goods for homes and hotels across India.')).toEqual(['We are a maker of steel kitchen goods for homes and hotels across India.']);
    expect(
      business(
        'We are engaged in the business of making steel kitchen goods for homes and hotels.',
        'We are a well established kitchen goods company with two plants in the north of India and a network of dealers.',
      ),
    ).toEqual(['We are a well established kitchen goods company with two plants in the north of India and a network of dealers.']);
  });

  it('does not take a sentence about the offer documents from a price band advertisement', () => {
    const ctx = document(
      [
        page([
          line(700, [40, 'The Red Herring Prospectus of our Company is a material document for inspection in relation to the Offer.']),
          line(688, [40, 'Our Company is a maker of steel kitchen goods for homes and hotels across India.']),
        ]),
      ],
      'PRICE_BAND_AD',
    );
    extractPriceBandAd(ctx);
    expect(values(ctx, 'issuer.business')).toEqual(['Our Company is a maker of steel kitchen goods for homes and hotels across India.']);
  });
});

describe('promoter shares in the offer for sale', () => {
  const offerSentence = (shares: string) => line(740, [40, `INITIAL PUBLIC OFFER OF UP TO [●] EQUITY SHARES COMPRISING A FRESH ISSUE OF UP TO [●] EQUITY SHARES AND AN OFFER FOR SALE OF UP TO ${shares} EQUITY SHARES.`]);
  /** A cover table whose share column holds bare counts under a "No. of equity shares offered" heading. */
  const countTable = (countHeading: string) =>
    page([
      offerSentence('455,000'),
      line(700, [40, 'DETAILS OF THE SELLING SHAREHOLDERS, OFFER FOR SALE AND THE WEIGHTED AVERAGE COST OF ACQUISITION']),
      line(688, [60, 'NAME OF THE SELLING'], [300, countHeading], [450, 'WEIGHTED AVERAGE COST']),
      line(683, [220, 'TYPE'], [450, 'OF ACQUISITION ON FULLY']),
      line(678, [70, 'SHAREHOLDER'], [330, 'OFFERED'], [460, 'DILUTED BASIS*']),
      // the name and the type wrap above and below the line of figures
      line(660, [35, 'Kavya Steel Private'], [200, 'Promoter Selling']),
      line(655, fig(388, '4,20,000'), fig(515, '19.65')),
      line(650, [35, 'Limited'], [210, 'Shareholder']),
      line(640, [35, 'Rohan Iyer'], [200, 'Other Selling Shareholder'], fig(382, '35,000'), fig(515, '58.85')),
      line(620, [35, '*As certified by the statutory auditor.']),
    ]);

  it('reads a bare count in a column headed as the number of equity shares offered', () => {
    const t = readCoverSellers([countTable('NO. OF EQUITY SHARES')])!;
    expect(t.rows.map((r) => [r.name, r.category, r.shares, r.cost])).toEqual([
      ['Kavya Steel Private Limited', 'Promoter', 420000, '19.65'],
      ['Rohan Iyer', 'Other', 35000, '58.85'],
    ]);
    const ctx = document([countTable('NO. OF EQUITY SHARES')]);
    extractRhp(ctx);
    expect(values(ctx, 'cap.promoterOfsShares')).toEqual([420000]);
  });

  it('does not take a bare figure as a count where the column may hold an amount', () => {
    const t = readCoverSellers([countTable('NO. OF EQUITY SHARES / AMOUNT')])!;
    expect(t.rows.map((r) => r.shares)).toEqual([null, null]);
  });

  const comprising = (investorShares: string) =>
    page(
      [
        line(700, [20, 'INITIAL PUBLIC OFFERING OF UP TO [●] EQUITY SHARES OF FACE VALUE OF ₹ 2 EACH OF ZENITH TOOLS LIMITED. THE OFFER COMPRISES OF A FRESH ISSUE OF UP TO [●] EQUITY SHARES']),
        line(692, [20, 'AGGREGATING UP TO ₹ 900.00 MILLION AND AN OFFER FOR SALE OF UP TO 311,700 EQUITY SHARES OF FACE VALUE OF ₹ 2 EACH (THE “OFFERED SHARES”) AGGREGATING UP TO ₹ [●]']),
        line(684, [20, 'MILLION (THE “OFFER FOR SALE”), COMPRISING UP TO 124,300 EQUITY SHARES OF FACE VALUE OF ₹ 2 EACH AGGREGATING TO ₹ [●] MILLION BY ASHA RAO (“PROMOTER SELLING']),
        line(676, [20, 'SHAREHOLDER”), UP TO 31,450 EQUITY SHARES OF FACE VALUE OF ₹ 2 EACH AGGREGATING TO ₹ [●] MILLION BY MEERA RAO, UP TO 21,850 EQUITY SHARES OF FACE VALUE OF ₹ 2 EACH']),
        line(668, [20, 'AGGREGATING TO ₹ [●] MILLION BY RAO FAMILY TRUST (MEERA RAO AND RAO FAMILY TRUST, COLLECTIVELY THE “PROMOTER GROUP SELLING SHAREHOLDERS”), AND UP TO']),
        line(660, [20, `${investorShares} EQUITY SHARES OF FACE VALUE OF ₹ 2 EACH AGGREGATING TO ₹ [●] MILLION BY THE INVESTOR SELLING SHAREHOLDERS (AS DEFINED BELOW). THE OFFER SHALL`]),
        line(652, [20, 'CONSTITUTE [●] % OF THE POST-OFFER PAID-UP EQUITY SHARE CAPITAL OF OUR COMPANY.']),
      ],
      2,
    );

  it('reads the sellers of a cover paragraph that states the offer for sale first and then lists who sells', () => {
    const ctx = document([comprising('134,100')]);
    extractRhp(ctx);
    expect((values(ctx, 'issue.sellingShareholders')[0] as TableValue).rows.map((r) => r.slice(0, 3))).toEqual([
      ['Asha Rao', 'Promoter', 124300],
      ['Meera Rao', 'Promoter group', 31450],
      ['Rao Family Trust', 'Promoter group', 21850],
      ['Investor selling shareholders (named together)', 'Investor', 134100],
    ]);
    expect(values(ctx, 'cap.promoterOfsShares')).toEqual([177600]);
    expect(ctx.out.filter((c) => c.fieldKey === 'issue.ofsShares' && c.method === 'derived-in-source').map((c) => c.value)).toEqual([311700]);
  });

  it('takes no total from such a paragraph when the sellers read do not add up to the total it states', () => {
    const ctx = document([comprising('104,100')]);
    extractRhp(ctx);
    expect(values(ctx, 'cap.promoterOfsShares')).toEqual([]);
    expect(ctx.out.filter((c) => c.fieldKey === 'issue.ofsShares' && c.method === 'derived-in-source')).toEqual([]);
    expect(ctx.notes.join(' ')).toMatch(/the 4 rows read add up to 2,81,700 shares, not the 3,11,700 offered for sale/);
  });
});

describe('offer size of an issue with no employee reservation', () => {
  const issueChapter = (net: string) =>
    document([
      page(
        [
          line(700, [42, 'Equity Shares offered'], [230, 'Issue of up to 18,63,600 Equity Shares of face value of ₹10 each fully paid-up']),
          line(688, [42, 'Out of which:']),
          line(676, [42, 'Reserved for Market Makers'], [230, 'Up to 98,400 Equity Shares of face value of ₹10 each fully paid-up']),
          line(664, [42, 'Net Issue to the Public'], [230, `Up to ${net} Equity Shares of face value of ₹10 each fully paid-up`]),
        ],
        58,
        'THE ISSUE',
      ),
    ]);

  it('reads no employee reservation where the market maker portion and the net issue make up the whole issue', () => {
    const ctx = issueChapter('17,65,200');
    extractRhp(ctx);
    const c = ctx.out.filter((x) => x.fieldKey === 'issue.employeeReservationShares');
    expect(c.map((x) => [x.value, x.method])).toEqual([[0, 'derived-in-source']]);
    expect(c[0].notes!.join(' ')).toMatch(/add up to the whole issue; no shares are reserved for employees/);
  });

  it('reads nothing where the parts do not add up to the whole issue', () => {
    const ctx = issueChapter('17,45,200');
    extractRhp(ctx);
    expect(values(ctx, 'issue.employeeReservationShares')).toEqual([]);
  });

  const rec = (id: string, value: FieldValue, unit: Unit): FieldRecord =>
    ({ id, fieldKey: id, label: id, period: null, value, unit, status: 'single-source', primary: null, candidates: [], confidence: 0.9 }) as unknown as FieldRecord;
  const sizes = (reserved: number) => {
    const fields = Object.fromEntries(
      [rec('issue.totalOfferShares', 1863600, 'SHARES'), rec('issue.priceBandHigh', 137, 'INR_PER_SHARE'), rec('issue.priceBandLow', 131, 'INR_PER_SHARE'), rec('issue.employeeReservationShares', reserved, 'SHARES')].map((r) => [r.id, r]),
    );
    return computeMetrics(fields, { annual: [], stub: [], latestAnnual: null }, DEFAULT_PARAMS).metrics;
  };

  it('works out the offer size at the cap and the floor without an employee discount where no shares are reserved', () => {
    const m = sizes(0);
    expect([m.offerSizeAtCap.status, m.offerSizeAtCap.value]).toEqual(['ok', 1863600 * 137]);
    expect([m.offerSizeAtFloor.status, m.offerSizeAtFloor.value]).toEqual(['ok', 1863600 * 131]);
    expect(m.offerSizeAtCap.formula).toMatch(/no employee reservation, so no employee discount/);
  });

  it('still needs the employee discount where shares are reserved for employees', () => {
    expect(sizes(25300).offerSizeAtCap.status).toBe('missing-input');
  });
});

describe('objects of the issue named only in the table', () => {
  const chapter = (lead: string) =>
    document([
      page(
        [
          line(400, [72, lead]),
          line(360, [36, 'UTILISATION OF NET PROCEEDS']),
          line(326, [514, '(₹ in lakhs)']),
          line(314, [42, 'Particulars'], [241, 'Estimated Amount to be utilized from Net Proceeds']),
          line(290, [42, '1. Purchase of new machinery'], [300, 'Upto 873.40']),
          line(278, [42, '2. General Corporate Purposes'], [320, '[●]']),
          line(266, [42, 'Net Proceeds'], [320, '[●]']),
        ],
        97,
        'OBJECTS OF THE ISSUE',
      ),
    ]);

  it('lists the objects the table names where no sentence sums them up', () => {
    const ctx = chapter('Our Company proposes to utilise the net proceeds towards funding the objects of the Issue in the following manner:');
    extractRhp(ctx);
    const c = ctx.out.filter((x) => x.fieldKey === 'objects.summary');
    expect(c.map((x) => [x.value, x.method, x.citation.page])).toEqual([['The net proceeds are to be used for: Purchase of new machinery; General Corporate Purposes.', 'derived-in-source', 97]]);
  });

  it('keeps the sentence that sums up the objects where the chapter has one', () => {
    const ctx = chapter('The objects of the Offer are the purchase of new machinery and general corporate purposes.');
    extractRhp(ctx);
    expect(values(ctx, 'objects.summary')).toEqual(['The objects of the Offer are the purchase of new machinery and general corporate purposes.']);
  });
});

/**
 * Readers that left a standard section of the note short on IPOs they had not seen before: the
 * description of the business, and the shares the promoters sell in the offer for sale. The pages
 * here are made up.
 */
import { describe, expect, it } from 'vitest';
import { computeMetrics } from '../src/engine/calc/metrics';
import { newContext } from '../src/engine/extract/common';
import { extractPriceBandAd } from '../src/engine/extract/priceBandAd';
import { asPrinted, definedLeadManagers, extractRhp } from '../src/engine/extract/rhp';
import { readCoverSellers } from '../src/engine/extract/sellers';
import { extractStatementRows, readStatementTables } from '../src/engine/extract/statements';
import { periodFromHeader } from '../src/engine/catalog/periods';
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

describe('statements and dates printed with small faults', () => {
  const C = [380, 460, 540];
  const row = (y: number, label: string, ...f: string[]): Line => line(y, [60, label], ...f.map((t, i) => fig(C[i], t)));
  const YEARS = (y: number) => line(y, [60, 'Particulars'], fig(384, 'March 31, 2026'), fig(464, 'March 31, 2025'), fig(544, 'March 31, 2024'));
  const read = (...lines: Line[]) => {
    const ctx = document([page(lines)]);
    extractStatementRows(ctx, readStatementTables(ctx.parsed.pages, 'MILLION'), 'Restated Financial Statements', 0.95);
    return (key: string) => ctx.out.filter((c) => c.fieldKey === key).map((c) => [c.period, c.value]);
  };
  const three = (a: number, b: number, c: number) => [['FY2026', a], ['FY2025', b], ['FY2024', c]];

  it('reads the years of a cash flow statement through the heading of its first block', () => {
    const got = read(
      line(760, [180, 'Restated statement of cash flows']),
      line(745, [60, 'Particulars'], fig(384, 'For the year'), fig(464, 'For the year'), fig(544, 'For the year')),
      line(733, fig(384, 'ended March'), fig(464, 'ended March'), fig(544, 'ended March')),
      line(721, fig(384, '31, 2026'), fig(464, '31, 2025'), fig(544, '31, 2024')),
      line(709, [60, 'A. Cash flow from operating activities:']),
      row(697, 'Net profit before taxation', '812.10', '701.20', '640.30'),
      row(685, 'Income taxes paid', '(202.10)', '(190.20)', '(170.30)'),
      row(673, 'Net cash (utilised)/generated in operating activities', '610.00', '511.00', '470.00'),
    );
    expect(got('fin.cfo')).toEqual(three(610e6, 511e6, 470e6));
  });

  it('gives a heading that only comes near the next column to the one it stands over', () => {
    const got = read(
      line(756, [60, 'Restated statement of assets and liabilities']),
      line(744, [338, 'As at July']),
      line(738, [420, 'As at March 31,']),
      line(732, [370, '31']),
      line(720, [360, '2025'], [406, '2025'], [452, '2024'], [498, '2023']),
      ...([['Total fixed assets (a)', '310.00', '300.00', '200.00', '100.00'], ['Total current assets', '7,263.92', '6,703.07', '4,956.41', '3,619.88'], ['Total assets', '7,573.92', '7,003.07', '5,156.41', '3,719.88']] as const).map(([l, ...f], i) =>
        line(690 - 12 * i, [103, l], fig(371, f[0]), fig(426, f[1]), fig(471, f[2]), fig(514, f[3])),
      ),
    );
    expect(got('fin.totalAssets')).toEqual([['4M2025-07', 7573.92e6], ['FY2025', 7003.07e6], ['FY2024', 5156.41e6], ['FY2023', 3719.88e6]]);
  });

  it('takes the operating cash flow after tax where the line before it has the same name', () => {
    const got = read(
      line(760, [180, 'Restated statement of cash flows']),
      YEARS(740),
      line(709, [60, '[A] Cash flow from operating activities']),
      row(697, 'Profit before tax', '812.10', '701.20', '640.30'),
      row(685, 'Cash flow from operating activities', '812.10', '701.20', '640.30'),
      row(673, 'Less - Tax paid', '(202.10)', '(190.20)', '(170.30)'),
      row(661, 'Cash flow from operating activities [A]', '610.00', '511.00', '470.00'),
    );
    expect(got('fin.cfo')).toEqual(three(610e6, 511e6, 470e6));
  });

  it('reads the line below a row of dashes as its own, and a balance sheet whose title is misspelt', () => {
    const pl = read(
      line(760, [180, 'Restated statement of profit and loss']),
      YEARS(740),
      row(716, 'V Profit before exceptional items and tax', '96.10', '84.20', '73.30'),
      line(704, [60, 'VI Exceptional items'], [300, '-'], [410, '-']),
      row(692, 'VII Profit before tax', '96.10', '84.20', '73.30'),
      row(680, 'IX Profit for the year', '71.00', '62.00', '54.00'),
    );
    expect(pl('fin.pbt')).toEqual(three(96.1e6, 84.2e6, 73.3e6));
    const bs = read(line(760, [180, 'RESTATED STATEMENT OF ASSETS AND LIABILITES']), YEARS(740), row(716, '(a) Inventories', '40.00', '30.00', '20.00'), row(704, 'TOTAL ASSETS', '910.00', '820.00', '730.00'));
    expect(bs('fin.totalAssets')).toEqual(three(910e6, 820e6, 730e6));
  });

  it('takes the statements of the group where the document prints the company alone as well', () => {
    const sheet = (title: string, no: number, ...f: string[]) => page([line(760, [180, title]), YEARS(740), row(716, 'Inventories', '40.00', '30.00', '20.00'), row(704, 'Total Assets', ...f)], no);
    const read2 = (...pages: ParsedPage[]) => {
      const ctx = document(pages);
      extractStatementRows(ctx, readStatementTables(pages, 'MILLION'), 'Restated Financial Statements', 0.95);
      return ctx.out.filter((c) => c.fieldKey === 'fin.totalAssets').map((c) => [c.period, c.value]);
    };
    const own = sheet('Restated standalone statement of assets and liabilities', 1, '510.00', '420.00', '330.00');
    const group = sheet('Restated consolidated statement of assets and liabilities', 2, '910.00', '820.00', '730.00');
    expect(read2(own, group)).toEqual(three(910e6, 820e6, 730e6));
    // an issuer with no subsidiary prints its own alone
    expect(read2(own)).toEqual(three(510e6, 420e6, 330e6));
  });

  it('does not take a dash in a line on discontinued operations for a profit of nil', () => {
    const got = read(line(760, [180, 'Restated statement of profit and loss']), YEARS(740), row(716, 'Revenue from operations', '500.00', '400.00', '300.00'), row(704, 'Profit for the period (a)', '-', '-', '-'));
    expect(got('fin.revenue')).toHaveLength(3);
    expect(got('fin.pat')).toEqual([]);
  });

  it('reads a closing date with a comma after the month, and a registrar whose defined term wraps', () => {
    const ctx = document([
      page([line(700, [60, 'BID/OFFER CLOSES ON Friday, June, 26, 2026*'])], 1),
      page([line(700, [60, '“Registrar to the Offer” or'], [220, 'Example Registry India Private Limited (formerly Sample Registry Limited)']), line(688, [60, '“Registrar”'])], 12, 'DEFINITIONS AND ABBREVIATIONS'),
    ]);
    extractRhp(ctx);
    expect(values(ctx, 'issue.closeDate')).toEqual(['2026-06-26']);
    expect(values(ctx, 'issue.registrar')).toEqual(['Example Registry India Private Limited']);
  });
});

describe('cover facts in the forms other offer documents print', () => {
  const DEF = 'DEFINITIONS AND ABBREVIATIONS';
  const managers = (...texts: string[]) => definedLeadManagers(document([page(texts.map((t, i) => line(700 - 12 * i, [60, t])), 9, DEF)]).parsed)?.names ?? null;

  it('takes the lead managers from the list the definitions print, with the defined term out of it', () => {
    expect(managers('The book running lead managers to the Offer, namely, Alpha Capital Company Limited, Beta or “BRLMs” Securities Limited, Gamma Advisory and Securities (India) Private Limited and Delta Private Limited', 'Broker Centres')).toEqual(['Alpha Capital Company Limited', 'Beta Securities Limited', 'Gamma Advisory and Securities (India) Private Limited', 'Delta Private Limited']);
    expect(managers('The book running lead managers to the Offer, namely, Alpha and Beta', 'Broker Centres', '“Alpha” Alpha Capital Limited “Banker” A bank', '“Beta” Beta India Private Limited “Client ID” A number')).toEqual(['Alpha Capital Limited', 'Beta India Private Limited']);
    // the defined term over two lines, its second one before the end of the name
    expect(managers('“BRLM” / “Book Book Running Lead Manager to the Issue, in this case being Alpha Securities Private', 'Running Lead Manager” Limited.', '“Bidding Centres” Centres')).toEqual(['Alpha Securities Private Limited']);
    // a short term with no entry of its own: the list is not whole, so none is given
    expect(managers('The book running lead managers to the Offer, namely, Alpha and Beta', 'Broker Centres', '“Alpha” Alpha Capital Limited “Banker” A bank')).toBeNull();
  });

  it('reads the cover of an SME offer document in small print', () => {
    const ctx = document([
      page([
        line(760, [400, 'Red Herring Prospectus']),
        line(748, [400, 'Dated: July 06, 2026']),
        line(730, [200, 'SAMPLE TOOLS LIMITED']),
        line(718, [200, 'CIN: U26401GJ2017PLC095719']),
        line(700, [60, 'ANIL SAMPLE AND SAMPLE HOLDINGS LLP ARE THE PROMOTERS OF OUR COMPANY']),
        line(680, [170, 'FRESH ISSUE'], [330, 'TOTAL ISSUE']),
        line(676, [60, 'TYPE']),
        line(672, [180, 'SIZE'], [340, 'SIZE']),
        line(660, [330, '3115200 Equity']),
        line(656, [170, '3115200 Equity']),
        line(652, [340, 'Shares']),
        line(648, [60, 'Fresh Issue'], [170, 'Shares aggregating']),
        line(600, [60, 'The face value of the Equity Shares is ₹ 10/- each.']),
        line(588, [60, 'The Equity Shares are proposed to be listed on the EMERGE Platform of National Stock Exchange of India Limited.']),
        line(570, [60, 'BID/ISSUE CLOSES'], [160, 'Thursday, July 16, 2026**']),
      ]),
    ]);
    extractRhp(ctx);
    const one = (k: string) => values(ctx, k)[0];
    expect([one('issue.rhpDate'), one('issuer.cin'), one('issue.freshIssueShares'), one('issue.totalOfferShares'), one('issue.faceValue'), one('issue.closeDate')]).toEqual(['2026-07-06', 'U26401GJ2017PLC095719', 3115200, 3115200, 10, '2026-07-16']);
    expect(one('issue.exchanges')).toEqual(['NSE']);
    expect(one('issuer.promoters')).toHaveLength(2);
  });

  it('writes a name as the document writes it, and leaves one printed in capitals only', () => {
    const doc = document([page([line(700, [60, 'ABC TMT LIMITED']), line(688, [60, 'ABC TMT Limited was incorporated in 2013. ABC TMT Limited makes bars.'])])]).parsed;
    expect(asPrinted(doc, 'ABC TMT LIMITED')).toBe('ABC TMT Limited');
    expect(asPrinted(doc, 'XYZ TMT LIMITED')).toBeNull();
  });
});

describe('what a second set of fresh offer documents showed', () => {
  const fact = (ctx: Ctx, key: string) => ctx.out.filter((c) => c.fieldKey === key).map((c) => (c.period ? [c.period, c.value] : c.value));

  it('files half-year columns under the half year when the line of heading words is long', () => {
    const C = [310, 385, 449, 513, 577];
    const row = (y: number, label: string, ...f: string[]): Line => line(y, [56, label], ...f.map((t, i) => fig(C[i], t)));
    const sheet = page([
      line(751, [56, 'Restated Statement of Profit and Loss']),
      line(741, [458, '(Indian Rupee in Million)']),
      line(716, [56, 'Particulars'], [245, 'ended September'], [320, 'ended September'], [391, 'ended March 31,'], [464, 'ended March 31,'], [530, 'ended March 31,']),
      line(705, fig(300, '30, 2025'), fig(375, '30, 2024'), fig(440, '2025'), fig(505, '2024'), fig(568, '2023')),
      row(680, 'Total Revenue from Operations', '294.80', '245.20', '497.30', '375.30', '283.50'),
      row(668, 'Profit before tax', '94.80', '85.20', '197.30', '175.30', '83.50'),
    ]);
    const ctx = document([sheet]);
    extractStatementRows(ctx, readStatementTables([sheet], null), 'Restated Financial Statements', 0.95);
    expect(fact(ctx, 'fin.pbt')).toEqual([['6M2025-09', 94.8e6], ['6M2024-09', 85.2e6], ['FY2025', 197.3e6], ['FY2024', 175.3e6], ['FY2023', 83.5e6]]);
    // the month lost altogether: no period, never the year to 31 March
    expect(periodFromHeader('30, 2025', '', { column: true })).toBeNull();
    expect(periodFromHeader('31, 2025', 'ended March', { column: true })?.key).toBe('FY2025');
  });

  it('reads the ratios of the group where the basis for the price gives those of the company alone too', () => {
    const ctx = document([
      page(
        [
          line(760, [72, '1. Basic and Diluted Earnings per Share (“EPS”)']),
          line(745, [72, 'Year ended'], [330, 'Basic & Diluted EPS (₹)'], [500, 'Weight']),
          line(733, [72, 'As per our Restated Standalone Financial Statements:']),
          line(721, [72, 'March 31, 2026'], [371, '0.07'], [513, '3']),
          line(709, [72, 'As per our Restated Consolidated Financial Statements:']),
          line(697, [72, 'March 31, 2026'], [365, '(0.11)'], [514, '3']),
          line(680, [72, 'III.Return on Net Worth (“RoNW”)']),
          line(668, [72, 'Fiscal 2026'], [365, '39.54%'], [514, '3']),
          line(656, [72, 'Fiscal 2025'], [365, '(4.62) %'], [514, '2']),
          line(640, [72, '4. Industry P/E ratio']),
          line(628, [72, 'Highest'], [210, '38.67'], [280, 'Sample Engineers Limited'], [462, '10.00']),
          line(616, [72, 'Average'], [210, '38.67'], [336, '-'], [472, '-']),
        ],
        90,
        'BASIS FOR OFFER PRICE',
      ),
    ]);
    extractRhp(ctx);
    expect(fact(ctx, 'fin.epsBasic')).toEqual([['FY2026', -0.11]]);
    expect(fact(ctx, 'val.ronw')).toEqual([['FY2026', 39.54], ['FY2025', -4.62]]);
    expect([fact(ctx, 'val.peerPeHigh'), fact(ctx, 'val.peerPeAvg')]).toEqual([[38.67], [38.67]]);
  });

  it('takes the holding of the promoters with their group, not the running total of one of them', () => {
    const CAP = 'CAPITAL STRUCTURE';
    const ctx = document([
      page(
        [
          line(760, [60, '15. Shareholding of our Promoters']),
          line(740, [60, 'March 18, 2018'], [160, '500'], [300, 'Transfer from'], [440, '0.88%']),
          line(728, [60, 'March 28, 2022'], [160, '48,29,500'], [300, 'Allotment'], [440, '61.04%']),
          line(716, [60, 'Total'], [160, '48,30,000'], [440, '61.92%']),
        ],
        84,
        CAP,
      ),
      page(
        [
          line(760, [60, '16. Details of the Pre and Post Offer Shareholding of our Promoters and Promoter Group is as below:']),
          line(740, [60, 'Asha Sample'], [160, '48,30,000'], [300, '61.92%']),
          line(728, [60, 'Ravi Sample'], [160, '24,69,989'], [300, '31.67%']),
          line(716, [60, 'Total'], [160, '72,99,989'], [300, '93.59%'], [400, '72,99,989'], [480, '68.28%']),
        ],
        85,
        CAP,
      ),
    ]);
    extractRhp(ctx);
    expect([fact(ctx, 'cap.promoterPreShares'), fact(ctx, 'cap.promoterPrePct')]).toEqual([[7299989], [93.59]]);
  });

  it('does not file the figures of an issuer that closes its books in December under years to March', () => {
    const rows = (month: string) => [
      line(760, [72, '1. Basic and Diluted Earnings per Share (“EPS”)']),
      line(745, [72, 'Year ended'], [330, 'Basic & Diluted EPS (₹)'], [500, 'Weight']),
      ...[2026, 2025, 2024].map((y, i) => line(733 - 12 * i, [72, `Financial Year ended ${month} 31, ${y}`], [371, `${16 - i}.45`], [513, `${3 - i}`])),
      ...Array.from({ length: 9 }, (_, i) => line(680 - 12 * i, [72, `Figures are for the year ended ${month} 31, 2026 and are restated.`])),
    ];
    const read = (month: string) => {
      const ctx = document([page(rows(month), 90, 'BASIS FOR OFFER PRICE')]);
      extractRhp(ctx);
      return ctx;
    };
    expect(fact(read('March'), 'fin.epsBasic')).toEqual([['FY2026', 16.45], ['FY2025', 15.45], ['FY2024', 14.45]]);
    const dec = read('December');
    expect(fact(dec, 'fin.epsBasic')).toEqual([]);
    expect(dec.fieldNotes!.some((n) => n.keys.includes('fin.epsBasic') && /ends on December 31, not 31 March/.test(n.text))).toBe(true);
  });

  it('reads an earlier year from the company\u2019s own statements, with a doubt, where the group\u2019s do not go back to it', () => {
    const sheet = (title: string, no: number, years: string[], figures: string[]) =>
      page([line(760, [180, title]), line(740, [60, 'Particulars'], ...years.map((y, i) => fig(384 + 80 * i, `March 31, ${y}`))), line(716, [60, 'Inventories'], ...figures.map((_, i) => fig(380 + 80 * i, '40.00'))), line(704, [60, 'Total Assets'], ...figures.map((f, i) => fig(380 + 80 * i, f)))], no);
    const pages = [sheet('Restated consolidated statement of assets and liabilities', 1, ['2026', '2025'], ['910.00', '820.00']), sheet('Restated standalone statement of assets and liabilities', 2, ['2026', '2025', '2024'], ['510.00', '420.00', '330.00'])];
    const ctx = document(pages);
    extractStatementRows(ctx, readStatementTables(pages, 'MILLION'), 'Restated Financial Statements', 0.95);
    const got = ctx.out.filter((c) => c.fieldKey === 'fin.totalAssets');
    expect(got.map((c) => [c.period, c.value, !!c.doubts?.length])).toEqual([['FY2026', 910e6, false], ['FY2025', 820e6, false], ['FY2024', 330e6, true]]);
  });

  it('gives each label its own date where the labels stand in one row and the dates in the next', () => {
    const ctx = document([
      page([
        line(199, [36, 'ANCHOR PORTION ISSUE OPENS/ CLOSES ON*:'], [290, 'BID/ ISSUE OPENS ON:'], [459, 'BID/ ISSUE CLOSES ON**:']),
        line(189, [45, 'WEDNESDAY, OCTOBER 21, 2026 *'], [276, 'THURSDAY, OCTOBER 22, 2026'], [442, 'MONDAY, OCTOBER 26, 2026***']),
      ]),
    ]);
    extractRhp(ctx);
    expect([fact(ctx, 'issue.anchorBidDate'), fact(ctx, 'issue.openDate'), fact(ctx, 'issue.closeDate')]).toEqual([['2026-10-21'], ['2026-10-22'], ['2026-10-26']]);
  });

  it('lists the objects of the issue, and never the table that takes off the expenses or the cost of the whole project', () => {
    const OBJ = 'OBJECTS OF THE ISSUE';
    const ctx = document([
      page(
        [
          line(760, [72, 'The Offer comprises the Fresh Issue and the Offer for Sale. Our Company will not receive any proceeds from the Offer for Sale.']),
          line(740, [72, 'Particulars'], [420, 'Amount (₹ in lakhs)']),
          line(728, [72, 'Gross Proceeds of the Fresh Issue'], [430, '3,600.00']),
          line(716, [72, 'Less: Issue related expenses'], [440, '[●]']),
          line(690, [72, 'We intend to utilize the proceeds of the Issue to meet the following objects: -']),
          line(678, [72, '1)'], [90, 'Funding capital expenditure towards a new factory shed']),
          line(666, [90, 'and additional plant therein;']),
          line(654, [72, '2)'], [90, 'General Corporate Purpose.']),
          line(642, [72, '(Collectively referred as the “Objects”)']),
          line(610, [72, 'Utilisation of Net Proceeds']),
          line(598, [72, 'Particulars'], [420, 'Total estimated amount (₹ in lakhs)']),
          line(586, [72, 'New factory shed'], [430, '9,049.59']),
          line(574, [72, 'General Corporate Purpose'], [440, '[●]']),
        ],
        85,
        OBJ,
      ),
    ]);
    extractRhp(ctx);
    expect(fact(ctx, 'objects.summary')).toEqual(['The net proceeds are to be used for: Funding capital expenditure towards a new factory shed and additional plant therein; General Corporate Purpose.']);
    expect(fact(ctx, 'objects.freshIssueUse')).toEqual([]);
    expect(ctx.fieldNotes!.some((n) => /above the gross proceeds/.test(n.text))).toBe(true);
  });
});

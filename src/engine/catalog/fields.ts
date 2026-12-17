// Field catalogue: every data point the IPO Working and IC Note need.
// Money is stored in rupees (INR). "critical" fields block a complete note when missing;
// "non-critical" fields are reported as gaps; "optional" fields are informational.

import type { Board, FieldDef, FieldGroup, Mandatory, Unit } from '../types';
import { periodName } from './periods';

const BOTH: Board[] = ['MAINBOARD', 'SME'];

function f(
  key: string,
  label: string,
  group: FieldGroup,
  unit: Unit,
  mandatory: Mandatory,
  extra: Partial<FieldDef> = {},
): FieldDef {
  return { key, label, group, unit, mandatory, applicableTo: BOTH, ...extra };
}

const PERIODIC = { periodic: true, periods: 'annual+stub' as const };

export const FIELDS: FieldDef[] = [
  // ---------------------------------------------------------------- issuer
  f('issuer.name', 'Issuer name', 'issuer', 'TEXT', 'critical'),
  f('issuer.cin', 'Corporate identity number', 'issuer', 'TEXT', 'non-critical'),
  f('issuer.promoters', 'Promoters', 'issuer', 'LIST', 'non-critical'),
  f('issuer.business', 'Business description', 'issuer', 'TEXT', 'non-critical', { compare: 'none' }),
  f('issuer.industryReport', 'Industry report used in the offer document', 'issuer', 'TEXT', 'optional', {
    compare: 'none',
    description: 'Title of the industry report the offer document takes its industry and market data from: the issuer\'s industry in its own words.',
  }),
  f('issuer.industryMarket', 'Market size and growth', 'issuer', 'TABLE', 'non-critical', {
    compare: 'none',
    description: 'Sentences of "Industry Overview" that state the size of the issuer\'s market and its growth, quoted as printed with their pages.',
  }),
  f('issuer.strengths', 'Strengths', 'issuer', 'TABLE', 'non-critical', {
    compare: 'none',
    description: 'The qualitative factors of "Basis for Offer Price", else the competitive strengths of "Our Business", as the offer document words them, with their pages.',
  }),
  f('issuer.directors', 'Directors and their profiles', 'issuer', 'TABLE', 'non-critical', {
    compare: 'none',
    description: 'The board as "Our Management" states it: name, designation, DIN, age and the brief profile in the document\'s own words, with its page.',
  }),
  f('issue.underwriting', 'Underwriting', 'issue', 'TEXT', 'non-critical', { compare: 'none', description: 'What the offer document says of the underwriting agreement. Its table is as a rule completed only in the Prospectus.' }),
  f('issue.underwriters', 'Underwriters and shares underwritten', 'issue', 'TABLE', 'optional', { compare: 'none' }),
  f('issuer.industry', 'Industry (bank classification)', 'issuer', 'TEXT', 'critical', {
    classified: true,
    // a name from the bank's own exposure book: never sent to a model
    confidentiality: 'INTERNAL',
    description: 'Industry bucket of the bank\'s exposure book used for the industry concentration limit, proposed by matching the offer document\'s industry to the book.',
  }),
  f('issuer.group', 'Business group', 'issuer', 'TEXT', 'non-critical', {
    classified: true,
    description: 'Business group used for the group concentration limit. Individual promoters map to "No business group".',
  }),
  f('issuer.registeredOffice', 'Registered office', 'issuer', 'TEXT', 'optional', { compare: 'none' }),

  // ---------------------------------------------------------------- rating
  f('rating.longTerm', 'Long-term credit rating', 'rating', 'TEXT', 'critical', { compare: 'symbol' }),
  f('rating.outlook', 'Rating outlook', 'rating', 'TEXT', 'critical'),
  f('rating.agency', 'Rating agency', 'rating', 'TEXT', 'non-critical'),
  f('rating.shortTerm', 'Short-term credit rating', 'rating', 'TEXT', 'optional', { compare: 'symbol' }),
  f('rating.instrument', 'Rated instrument', 'rating', 'TEXT', 'optional', { compare: 'none', description: 'What the long-term rating is for, as the rating rationale names it (bank facilities, a term loan, debentures).' }),
  f('rating.date', 'Date of the rating rationale', 'rating', 'DATE', 'optional', { description: 'The date of the rating agency\'s release the rating was read from.' }),

  // ---------------------------------------------------------------- issue
  f('issue.rhpDate', 'RHP date', 'issue', 'DATE', 'critical'),
  f('issue.type', 'Issue type', 'issue', 'TEXT', 'critical', { classified: true }),
  f('issue.board', 'Listing board', 'issue', 'TEXT', 'critical', { classified: true }),
  f('issue.exchanges', 'Proposed listing', 'issue', 'LIST', 'non-critical'),
  f('issue.totalOfferShares', 'Total offer size (shares)', 'issue', 'SHARES', 'critical'),
  f('issue.freshIssueShares', 'Fresh issue (shares)', 'issue', 'SHARES', 'non-critical'),
  f('issue.ofsShares', 'Offer for sale (shares)', 'issue', 'SHARES', 'non-critical'),
  f('issue.employeeReservationShares', 'Employee reservation (shares)', 'issue', 'SHARES', 'non-critical'),
  f('issue.employeeDiscount', 'Employee discount', 'issue', 'INR_PER_SHARE', 'non-critical', { absTolerance: 0.01 }),
  f('issue.faceValue', 'Face value', 'issue', 'INR_PER_SHARE', 'critical', { absTolerance: 0.001 }),
  f('issue.priceBandLow', 'Price band - floor', 'issue', 'INR_PER_SHARE', 'critical', { absTolerance: 0.005 }),
  f('issue.priceBandHigh', 'Price band - cap', 'issue', 'INR_PER_SHARE', 'critical', { absTolerance: 0.005 }),
  f('issue.lotSize', 'Minimum bid lot', 'issue', 'SHARES', 'critical'),
  f('issue.sizeAtCap', 'Offer size at cap price', 'issue', 'INR', 'critical', {
    tolerance: 0.001,
    description: 'Amount raised at the cap price as stated by the issuer (net of employee discount where applicable).',
  }),
  f('issue.sizeAtFloor', 'Offer size at floor price', 'issue', 'INR', 'non-critical', { tolerance: 0.001 }),
  f('issue.anchorBidDate', 'Anchor bidding date', 'issue', 'DATE', 'critical'),
  f('issue.openDate', 'Bid/offer opening date', 'issue', 'DATE', 'critical'),
  f('issue.closeDate', 'Bid/offer closing date', 'issue', 'DATE', 'critical'),
  f('issue.finalPrice', 'Final issue price', 'issue', 'INR_PER_SHARE', 'optional', { condition: 'postListing', absTolerance: 0.005 }),
  f('issue.allotmentDate', 'Basis of allotment date', 'issue', 'DATE', 'optional', { condition: 'postListing' }),
  f('issue.qibPortionPct', 'QIB portion (% of net offer)', 'issue', 'PCT', 'non-critical'),
  f('issue.niiPortionPct', 'Non-institutional portion (% of net offer)', 'issue', 'PCT', 'non-critical'),
  f('issue.retailPortionPct', 'Retail portion (% of net offer)', 'issue', 'PCT', 'non-critical'),
  f('issue.qibSharesExAnchor', 'QIB shares excluding anchor', 'issue', 'SHARES', 'non-critical'),
  f('issue.niiShares', 'Non-institutional shares', 'issue', 'SHARES', 'non-critical'),
  f('issue.retailShares', 'Retail shares', 'issue', 'SHARES', 'non-critical'),
  f('issue.marketMaker', 'Market maker', 'issue', 'TEXT', 'critical', { applicableTo: ['SME'] }),
  f('issue.marketMakerShares', 'Market maker reservation', 'issue', 'SHARES', 'non-critical', { applicableTo: ['SME'] }),
  f('issue.brlms', 'Book running lead managers', 'issue', 'LIST', 'non-critical'),
  f('issue.registrar', 'Registrar to the offer', 'issue', 'TEXT', 'non-critical'),
  f('issue.sellingShareholders', 'Selling shareholders and cost of acquisition', 'issue', 'TABLE', 'non-critical', { condition: 'ofs' }),

  // ---------------------------------------------------------------- objects of the issue
  f('objects.summary', 'Objects of the issue', 'objects', 'TEXT', 'critical', { compare: 'none' }),
  f('objects.freshIssueUse', 'Use of fresh issue proceeds', 'objects', 'TABLE', 'critical', { condition: 'freshIssue' }),

  // ---------------------------------------------------------------- capital structure
  // the descriptions use the words of the capital structure chapter, which the page search for a
  // missing value looks for
  f('cap.preIssueShares', 'Pre-issue equity shares', 'capital', 'SHARES', 'critical', {
    description: 'Equity shares in issue before the offer: the issued, subscribed and paid-up share capital before the offer (capital structure).',
  }),
  f('cap.postIssueShares', 'Post-issue equity shares', 'capital', 'SHARES', 'critical', {
    description: 'Equity shares in issue after the offer: the issued, subscribed and paid-up share capital after the offer (capital structure).',
  }),
  f('cap.promoterPreShares', 'Promoter and promoter group shares (pre-issue)', 'capital', 'SHARES', 'critical'),
  f('cap.promoterPrePct', 'Promoter and promoter group holding (pre-issue)', 'capital', 'PCT', 'critical', { absTolerance: 0.015 }),
  f('cap.promoterOfsShares', 'Shares offered by promoter and promoter group', 'capital', 'SHARES', 'non-critical'),
  f('cap.promoterPostPct', 'Promoter and promoter group holding (post-issue)', 'capital', 'PCT', 'critical', { absTolerance: 0.015 }),
  f('cap.nonPublicOtherShares', 'Non-promoter non-public shares (employee trusts)', 'capital', 'SHARES', 'non-critical'),

  // ---------------------------------------------------------------- financial statements (restated, consolidated)
  f('fin.revenue', 'Revenue from operations', 'financial', 'INR', 'critical', PERIODIC),
  f('fin.otherIncome', 'Other income', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.totalIncome', 'Total income', 'financial', 'INR', 'critical', PERIODIC),
  f('fin.materialCost', 'Cost of materials consumed', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.inventoryChange', 'Changes in inventories', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.employeeCost', 'Employee benefits expense', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.financeCost', 'Finance costs', 'financial', 'INR', 'critical', PERIODIC),
  f('fin.depreciation', 'Depreciation and amortisation', 'financial', 'INR', 'critical', PERIODIC),
  f('fin.otherExpenses', 'Other expenses', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.totalExpenses', 'Total expenses', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.pbtPreExceptional', 'Profit before exceptional items and tax', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.exceptionalItems', 'Exceptional items', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.pbt', 'Profit before tax', 'financial', 'INR', 'critical', PERIODIC),
  f('fin.pat', 'Profit after tax', 'financial', 'INR', 'critical', PERIODIC),
  f('fin.epsBasic', 'Basic EPS', 'financial', 'INR_PER_SHARE', 'non-critical', { ...PERIODIC, absTolerance: 0.005 }),
  f('fin.epsDiluted', 'Diluted EPS', 'financial', 'INR_PER_SHARE', 'critical', { ...PERIODIC, absTolerance: 0.005 }),
  f('fin.ppe', 'Property, plant and equipment', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.intangibles', 'Intangible assets', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.cwip', 'Capital work-in-progress', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.inventories', 'Inventories', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.tradeReceivables', 'Trade receivables', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.cash', 'Cash and bank balances', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.otherBankBalances', 'Other bank balances', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.currentAssets', 'Total current assets', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.nonCurrentAssets', 'Total non-current assets', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.totalAssets', 'Total assets', 'financial', 'INR', 'critical', PERIODIC),
  f('fin.shareCapital', 'Equity share capital', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.otherEquity', 'Other equity', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.totalEquity', 'Total equity (net worth)', 'financial', 'INR', 'critical', PERIODIC),
  f('fin.ltBorrowings', 'Long-term borrowings', 'financial', 'INR', 'critical', PERIODIC),
  f('fin.stBorrowings', 'Short-term borrowings', 'financial', 'INR', 'critical', PERIODIC),
  f('fin.totalBorrowings', 'Total borrowings (as disclosed)', 'financial', 'INR', 'optional', PERIODIC),
  f('fin.leaseLiabilities', 'Lease liabilities', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.deferredTaxLiab', 'Deferred tax liabilities (net)', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.tradePayables', 'Trade payables', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.nonCurrentLiabilities', 'Total non-current liabilities', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.currentLiabilities', 'Total current liabilities', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.totalEquityAndLiabilities', 'Total equity and liabilities', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.cfo', 'Net cash from operating activities', 'financial', 'INR', 'critical', PERIODIC),
  f('fin.cfi', 'Net cash from investing activities', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.cff', 'Net cash from financing activities', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.capex', 'Purchase of property, plant and equipment and intangibles', 'financial', 'INR', 'non-critical', PERIODIC),
  f('fin.closingCash', 'Cash and cash equivalents at end of period', 'financial', 'INR', 'non-critical', PERIODIC),

  // ---------------------------------------------------------------- KPIs reported by the issuer
  f('kpi.ebitda', 'EBITDA (reported)', 'kpi', 'INR', 'non-critical', PERIODIC),
  f('kpi.ebitdaMargin', 'EBITDA margin (reported)', 'kpi', 'PCT', 'non-critical', { ...PERIODIC, absTolerance: 0.006 }),
  f('kpi.patMargin', 'PAT margin (reported)', 'kpi', 'PCT', 'non-critical', { ...PERIODIC, absTolerance: 0.006 }),
  f('kpi.grossProfit', 'Gross profit (reported)', 'kpi', 'INR', 'non-critical', PERIODIC),
  f('kpi.grossMargin', 'Gross margin (reported)', 'kpi', 'PCT', 'non-critical', { ...PERIODIC, absTolerance: 0.006 }),
  f('kpi.revenueGrowth', 'Revenue growth (reported)', 'kpi', 'PCT', 'non-critical', { periodic: true, periods: 'annual', absTolerance: 0.006 }),
  f('kpi.roce', 'ROCE (reported)', 'kpi', 'PCT', 'non-critical', { ...PERIODIC, absTolerance: 0.006 }),
  f('kpi.roe', 'ROE (reported)', 'kpi', 'PCT', 'non-critical', { ...PERIODIC, absTolerance: 0.006 }),
  f('kpi.workingCapitalDays', 'Working capital days (reported)', 'kpi', 'DAYS', 'non-critical', { periodic: true, periods: 'annual' }),
  f('kpi.exportShare', 'Export share of revenue (reported)', 'kpi', 'PCT', 'optional', PERIODIC),
  f('kpi.orderBook', 'Confirmed order book', 'kpi', 'INR', 'non-critical', PERIODIC),
  f('kpi.fixedAssetTurnover', 'Net tangible fixed asset turnover (reported)', 'kpi', 'TIMES', 'optional', PERIODIC),

  // ---------------------------------------------------------------- valuation (basis for offer price, price band ad)
  f('val.ronw', 'Return on net worth (reported)', 'valuation', 'PCT', 'non-critical', { ...PERIODIC, absTolerance: 0.006 }),
  f('val.ronwWeighted', 'Weighted average RoNW (3 years)', 'valuation', 'PCT', 'non-critical', { absTolerance: 0.006 }),
  f('val.epsWeightedBasic', 'Weighted average basic EPS', 'valuation', 'INR_PER_SHARE', 'optional', { absTolerance: 0.006 }),
  f('val.epsWeightedDiluted', 'Weighted average diluted EPS', 'valuation', 'INR_PER_SHARE', 'optional', { absTolerance: 0.006 }),
  f('val.navPerShare', 'Net asset value per share', 'valuation', 'INR_PER_SHARE', 'non-critical', { ...PERIODIC, absTolerance: 0.006 }),
  f('val.peAtCap', 'P/E at cap price (diluted EPS)', 'valuation', 'TIMES', 'critical', { absTolerance: 0.006 }),
  f('val.peAtFloor', 'P/E at floor price (diluted EPS)', 'valuation', 'TIMES', 'non-critical', { absTolerance: 0.006 }),
  f('val.peerPeHigh', 'Peer group P/E - highest', 'valuation', 'TIMES', 'non-critical', { absTolerance: 0.006 }),
  f('val.peerPeLow', 'Peer group P/E - lowest', 'valuation', 'TIMES', 'non-critical', { absTolerance: 0.006 }),
  f('val.peerPeAvg', 'Peer group P/E - average', 'valuation', 'TIMES', 'critical', { absTolerance: 0.006 }),
  f('val.peers', 'Listed peer comparison', 'valuation', 'TABLE', 'non-critical'),
  f('val.mcapAtCap', 'Post-issue market capitalisation at cap', 'valuation', 'INR', 'critical', { tolerance: 0.0005 }),
  f('val.mcapAtFloor', 'Post-issue market capitalisation at floor', 'valuation', 'INR', 'non-critical', { tolerance: 0.0005 }),

  // ---------------------------------------------------------------- anchor allocation
  f('anchor.date', 'Anchor allocation date', 'anchor', 'DATE', 'critical', { condition: 'anchor' }),
  f('anchor.price', 'Anchor allocation price', 'anchor', 'INR_PER_SHARE', 'critical', { condition: 'anchor', absTolerance: 0.005 }),
  f('anchor.shares', 'Shares allocated to anchor investors', 'anchor', 'SHARES', 'critical', { condition: 'anchor' }),
  f('anchor.amount', 'Anchor amount raised', 'anchor', 'INR', 'critical', { condition: 'anchor', tolerance: 0.0005 }),
  f('anchor.investorCount', 'Number of anchor allottees', 'anchor', 'COUNT', 'non-critical', { condition: 'anchor' }),
  f('anchor.mfShares', 'Shares allocated to domestic mutual funds', 'anchor', 'SHARES', 'non-critical', { condition: 'anchor' }),
  f('anchor.mfPct', 'Domestic mutual fund share of anchor book', 'anchor', 'PCT', 'non-critical', { condition: 'anchor', absTolerance: 0.011 }),
  f('anchor.mfCount', 'Domestic mutual funds (count)', 'anchor', 'COUNT', 'optional', { condition: 'anchor' }),
  f('anchor.insuranceShares', 'Shares allocated to life insurers and pension funds', 'anchor', 'SHARES', 'optional', { condition: 'anchor' }),
  f('anchor.insurancePct', 'Life insurers and pension funds share of anchor book', 'anchor', 'PCT', 'optional', { condition: 'anchor', absTolerance: 0.011 }),
  f('anchor.allocations', 'Anchor allocation by investor', 'anchor', 'TABLE', 'non-critical', { condition: 'anchor' }),
  f('anchor.lockIn50End', 'Anchor lock-in end (50%)', 'anchor', 'DATE', 'optional', { condition: 'anchor' }),
  f('anchor.lockInRestEnd', 'Anchor lock-in end (remaining)', 'anchor', 'DATE', 'optional', { condition: 'anchor' }),

  // ---------------------------------------------------------------- market information (changes over time)
  f('mkt.subscriptionOverall', 'Subscription - overall', 'market', 'TIMES', 'non-critical', {
    changeable: true,
    freshnessHours: 24,
    tolerance: 0.02,
    finalAfter: 'issue.closeDate', condition: 'afterOpen',
    description: 'Final once the bid/offer period closes.',
  }),
  f('mkt.subscriptionQib', 'Subscription - QIB', 'market', 'TIMES', 'non-critical', { changeable: true, freshnessHours: 24, tolerance: 0.02, finalAfter: 'issue.closeDate', condition: 'afterOpen' }),
  f('mkt.subscriptionNii', 'Subscription - NII', 'market', 'TIMES', 'non-critical', { changeable: true, freshnessHours: 24, tolerance: 0.02, finalAfter: 'issue.closeDate', condition: 'afterOpen' }),
  f('mkt.subscriptionRetail', 'Subscription - retail', 'market', 'TIMES', 'non-critical', { changeable: true, freshnessHours: 24, tolerance: 0.02, finalAfter: 'issue.closeDate', condition: 'afterOpen' }),
  f('mkt.subscriptionEmployee', 'Subscription - employee', 'market', 'TIMES', 'optional', { changeable: true, freshnessHours: 24, tolerance: 0.02, finalAfter: 'issue.closeDate', condition: 'afterOpen' }),
  f('mkt.gmp', 'Grey market premium (unofficial)', 'market', 'INR_PER_SHARE', 'optional', { changeable: true, freshnessHours: 24 }),
  f('mkt.listingDate', 'Listing date', 'market', 'DATE', 'optional', { condition: 'postListing' }),
  f('mkt.listingPriceNse', 'Listing price (NSE)', 'market', 'INR_PER_SHARE', 'optional', { condition: 'postListing' }),
  f('mkt.cmp', 'Current market price', 'market', 'INR_PER_SHARE', 'non-critical', { changeable: true, freshnessHours: 24, condition: 'postListing' }),
  f('mkt.marketCap', 'Market capitalisation (current)', 'market', 'INR', 'optional', { changeable: true, freshnessHours: 24, condition: 'postListing' }),
  f('mkt.freeFloatMarketCap', 'Free-float market capitalisation (exchange)', 'market', 'INR', 'optional', { changeable: true, freshnessHours: 24, condition: 'postListing' }),
  f('mkt.week52High', '52-week high', 'market', 'INR_PER_SHARE', 'optional', { changeable: true, freshnessHours: 24, condition: 'postListing' }),
  f('mkt.week52Low', '52-week low', 'market', 'INR_PER_SHARE', 'optional', { changeable: true, freshnessHours: 24, condition: 'postListing' }),
  f('mkt.symbol', 'Exchange symbol', 'market', 'TEXT', 'optional'),
  f('mkt.isin', 'ISIN', 'market', 'TEXT', 'optional', { condition: 'postListing' }),

  // ---------------------------------------------------------------- risk
  f('risk.topRisks', 'Key risk factors', 'risk', 'TABLE', 'critical'),
  f('risk.contingentLiabilities', 'Contingent liabilities (latest)', 'risk', 'INR', 'non-critical'),
  f('risk.contingentTable', 'Summary of contingent liabilities (table)', 'risk', 'TABLE', 'non-critical', { compare: 'none', description: 'The items of "Summary of Contingent Liabilities" with their amounts, in each column the offer document prints, as printed.' }),
  f('risk.litigation', 'Outstanding litigation summary', 'risk', 'TEXT', 'non-critical', { compare: 'none' }),
  f('risk.litigationSummary', 'Summary of outstanding litigation (SEBI table)', 'risk', 'TABLE', 'non-critical', { compare: 'none', description: 'The table SEBI requires of cases by and against the issuer, its subsidiaries, directors, promoters and managers, by kind of case, with the amounts involved, as printed.' }),
  f('risk.signals', 'What the offer document says on notices, pledges, audit remarks, dues, defaults and customers', 'risk', 'TABLE', 'optional', { compare: 'none', description: 'Sentences of the offer document, as printed, that say such a matter has happened or has not. The Red Flag Detector reads them.' }),
  f('risk.materialityThreshold', 'Litigation materiality threshold', 'risk', 'INR', 'optional'),

  // ---------------------------------------------------------------- investment policy (internal, confidential)
  f('pol.version', 'Investment policy version', 'policy', 'TEXT', 'critical', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.effectiveDate', 'Investment policy effective date', 'policy', 'DATE', 'critical', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.minRating', 'Minimum issuer rating', 'policy', 'TEXT', 'critical', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.minOutlook', 'Minimum rating outlook', 'policy', 'TEXT', 'critical', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.minMcap', 'Minimum post-issue market capitalisation', 'policy', 'INR', 'critical', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.profitYears', 'Profitability track record (years)', 'policy', 'COUNT', 'critical', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.minFreeFloat', 'Minimum post-issue free float', 'policy', 'PCT', 'critical', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.maxBankHolding', 'Maximum bank holding in issuer', 'policy', 'PCT', 'critical', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.maxIndustryGroup', 'Industry / group allotment limit', 'policy', 'INR', 'critical', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.maxIssuer', 'Single issuer IPO limit', 'policy', 'INR', 'critical', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.annualLimit', 'Annual IPO investment limit', 'policy', 'INR', 'critical', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.cmeDirectPct', 'Direct capital market exposure limit (% of net worth)', 'policy', 'PCT', 'critical', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.cmeAggregatePct', 'Aggregate capital market exposure limit (% of net worth)', 'policy', 'PCT', 'critical', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.ipoSubLimit', 'IPO book sub-limit (outstanding)', 'policy', 'INR', 'non-critical', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.stopLossPct', 'Stop-loss from acquisition price', 'policy', 'PCT', 'critical', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.exposureMaxAgeDays', 'Maximum age of the exposure summary (days)', 'policy', 'COUNT', 'optional', { confidentiality: 'CONFIDENTIAL' }),
  // limits a policy can state as a share of the bank's net worth or capital, in place of a rupee amount or beside it
  f('pol.maxIndustryGroupPct', 'Industry / group allotment limit (% of net worth)', 'policy', 'PCT', 'optional', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.maxIssuerPct', 'Single issuer IPO limit (% of net worth)', 'policy', 'PCT', 'optional', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.annualLimitPct', 'Annual IPO investment limit (% of net worth)', 'policy', 'PCT', 'optional', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.ipoSubLimitPct', 'IPO book sub-limit (% of net worth)', 'policy', 'PCT', 'optional', { confidentiality: 'CONFIDENTIAL' }),
  // checks made only where the policy states them
  f('pol.maxStatHolding', 'Statutory limit on the holding in a company', 'policy', 'PCT', 'optional', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.singleBorrowerPct', 'Single borrower exposure limit (% of capital)', 'policy', 'PCT', 'optional', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.groupBorrowerPct', 'Group borrower exposure limit (% of capital)', 'policy', 'PCT', 'optional', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.defaulterCheck', 'Defaulter list check', 'policy', 'TEXT', 'optional', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.techProfitRule', 'Profit rule for technology-led issuers', 'policy', 'TEXT', 'optional', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.trackRecordYears', 'Years of track record asked of the issuer', 'policy', 'COUNT', 'optional', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.noLitigation', 'No material legal cases against the issuer', 'policy', 'TEXT', 'optional', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.defaultYears', 'Years without a default asked of the issuer', 'policy', 'COUNT', 'optional', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.noConflict', 'No conflict of interest with the issuer', 'policy', 'TEXT', 'optional', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.listing', 'Listing on a recognised stock exchange', 'policy', 'TEXT', 'optional', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.entityEquityPct', 'Ceiling on the equity investment in one entity (% of capital and reserves)', 'policy', 'PCT', 'optional', { confidentiality: 'CONFIDENTIAL' }),
  f('pol.allEquityPct', 'Ceiling on all equity investments (% of capital and reserves)', 'policy', 'PCT', 'optional', { confidentiality: 'CONFIDENTIAL' }),
  f('chk.trackRecord', 'Track record of the issuer (Met / Not met)', 'policy', 'TEXT', 'optional', { confidentiality: 'CONFIDENTIAL', description: 'Recorded by the person who looked into it. VeriIPO never fills it in.' }),
  f('chk.litigation', 'No material legal cases (Met / Not met)', 'policy', 'TEXT', 'optional', { confidentiality: 'CONFIDENTIAL', description: 'Recorded by the person who looked into it. VeriIPO never fills it in.' }),
  f('chk.pastDefault', 'No past default (Met / Not met)', 'policy', 'TEXT', 'optional', { confidentiality: 'CONFIDENTIAL', description: 'Recorded by the person who looked into it. VeriIPO never fills it in.' }),
  f('chk.conflict', 'No conflict of interest (Met / Not met)', 'policy', 'TEXT', 'optional', { confidentiality: 'CONFIDENTIAL', description: 'Recorded by the person who looked into it. VeriIPO never fills it in.' }),
  f('chk.defaulter', 'Result of the defaulter list check (Not listed / Listed)', 'policy', 'TEXT', 'optional', { confidentiality: 'CONFIDENTIAL', description: 'Recorded by the person who checked the lists. VeriIPO never fills it in.' }),
  f('pol.clauses', 'Policy clauses (as read)', 'policy', 'TABLE', 'optional', { confidentiality: 'CONFIDENTIAL' }),

  // ---------------------------------------------------------------- bank exposure (internal, restricted)
  f('exp.asOf', 'Exposure data as on', 'exposure', 'DATE', 'critical', { confidentiality: 'RESTRICTED' }),
  f('exp.netWorth', 'Bank net worth (for CME limits)', 'exposure', 'INR', 'critical', { confidentiality: 'RESTRICTED' }),
  f('exp.capitalBase', 'Bank capital funds / Tier I capital (for borrower limits)', 'exposure', 'INR', 'optional', { confidentiality: 'RESTRICTED' }),
  f('exp.equityTotal', 'All equity investments of the bank counted under the ceiling (current)', 'exposure', 'INR', 'optional', { confidentiality: 'RESTRICTED' }),
  f('exp.borrowerTotal', 'Total exposure to the issuer, credit and investment (current)', 'exposure', 'INR', 'optional', { confidentiality: 'RESTRICTED' }),
  f('exp.borrowerGroupTotal', 'Total exposure to the issuer group, credit and investment (current)', 'exposure', 'INR', 'optional', { confidentiality: 'RESTRICTED' }),
  f('exp.directCme', 'Direct capital market exposure (current)', 'exposure', 'INR', 'critical', { confidentiality: 'RESTRICTED' }),
  f('exp.aggregateCme', 'Aggregate capital market exposure (current)', 'exposure', 'INR', 'critical', { confidentiality: 'RESTRICTED' }),
  f('exp.ipoYtd', 'IPO investments in the financial year to date', 'exposure', 'INR', 'critical', { confidentiality: 'RESTRICTED' }),
  f('exp.ipoOutstanding', 'IPO book outstanding', 'exposure', 'INR', 'non-critical', { confidentiality: 'RESTRICTED' }),
  f('exp.industry', 'Existing exposure to the issuer industry', 'exposure', 'INR', 'critical', { confidentiality: 'RESTRICTED' }),
  f('exp.group', 'Existing exposure to the issuer group', 'exposure', 'INR', 'non-critical', { confidentiality: 'RESTRICTED' }),
  f('exp.issuer', 'Existing exposure to the issuer', 'exposure', 'INR', 'critical', { confidentiality: 'RESTRICTED' }),
  f('exp.issuerShares', 'Issuer shares already held by the bank', 'exposure', 'SHARES', 'non-critical', { confidentiality: 'RESTRICTED' }),
  f('exp.industryBook', 'IPO book by industry', 'exposure', 'TABLE', 'non-critical', { confidentiality: 'RESTRICTED' }),
  f('exp.groupBook', 'IPO book by business group', 'exposure', 'TABLE', 'optional', { confidentiality: 'RESTRICTED' }),
  f('exp.issuerBook', 'Holdings by issuer', 'exposure', 'TABLE', 'optional', { confidentiality: 'RESTRICTED' }),
];

export const FIELD_MAP: Record<string, FieldDef> = Object.fromEntries(FIELDS.map((d) => [d.key, d]));

export function fieldDef(key: string): FieldDef {
  const d = FIELD_MAP[key];
  if (!d) throw new Error(`Unknown field ${key}`);
  return d;
}

export function fieldId(key: string, period?: string | null): string {
  return period ? `${key}@${period}` : key;
}

export function splitFieldId(id: string): { key: string; period: string | null } {
  const i = id.indexOf('@');
  return i < 0 ? { key: id, period: null } : { key: id.slice(0, i), period: id.slice(i + 1) };
}

/** The name of a field from its id, with its period in words; the id itself when the catalogue has no such field. */
export function fieldLabel(id: string): string {
  const { key, period } = splitFieldId(id);
  const def = FIELD_MAP[key];
  return def ? `${def.label}${period ? ` (${periodName(period)})` : ''}` : id;
}

export const GROUP_LABELS: Record<FieldGroup, string> = {
  issuer: 'Issuer',
  rating: 'Credit rating',
  issue: 'Issue details',
  capital: 'Capital structure',
  objects: 'Objects of the issue',
  financial: 'Financial statements',
  kpi: 'Key performance indicators',
  valuation: 'Valuation',
  anchor: 'Anchor allocation',
  market: 'Market information',
  risk: 'Risk',
  policy: 'Investment policy',
  exposure: 'Bank exposure',
  deal: 'Proposed investment',
};

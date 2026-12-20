// Reusable IC note templates. A template fixes the section list, order, titles and which facts
// and calculations each section shows; the builder fills them from the case. Mainboard and SME
// issues use different templates (SME adds market-making, drops the credit-rating requirement
// where the policy does not need it, and so on). Templates are plain data so a bank can add its
// own without code changes to the builder.

import type { Board } from '../types';

export interface SectionSpec {
  id: string;
  title: string;
  /** a required section must be populated for the note to be complete */
  required: boolean;
  facts: string[]; // field keys (non-periodic) shown as extracted facts
  metrics: string[]; // metric ids shown as system calculations
  tables: string[]; // table builders
  narrative: boolean;
}

export interface NoteTemplate {
  id: string;
  name: string;
  board: Board;
  version: string;
  sections: SectionSpec[];
}

const common = {
  summary: { id: 'summary', title: 'Proposal summary', required: true, facts: ['issuer.name', 'issue.type', 'issue.board', 'issue.priceBandLow', 'issue.priceBandHigh', 'issue.openDate', 'issue.closeDate'], metrics: ['proposedInvestment', 'proposedShares', 'bidPrice', 'bankHoldingPct'], tables: ['policy-summary'], narrative: true },
  issuer: { id: 'issuer', title: 'Issuer profile', required: true, facts: ['issuer.name', 'issuer.cin', 'issuer.business', 'issuer.group', 'issuer.promoters', 'issuer.registeredOffice'], metrics: [], tables: [], narrative: true },
  // the industry and the strengths as the offer document states them, quoted with their pages
  industry: { id: 'industry', title: 'Industry profile', required: true, facts: ['issuer.industryReport', 'issuer.industryMarket'], metrics: [], tables: ['industry-market'], narrative: false },
  strengths: { id: 'strengths', title: 'Strengths', required: true, facts: ['issuer.strengths'], metrics: [], tables: ['strengths'], narrative: false },
  management: { id: 'management', title: 'Directors and management', required: true, facts: ['issuer.directors'], metrics: [], tables: ['directors'], narrative: false },
  rating: { id: 'rating', title: 'Credit rating', required: true, facts: ['rating.longTerm', 'rating.outlook', 'rating.agency', 'rating.shortTerm', 'rating.instrument', 'rating.date'], metrics: [], tables: [], narrative: false },
  issue: {
    id: 'issue', title: 'Issue structure', required: true,
    facts: ['issue.rhpDate', 'issue.type', 'issue.exchanges', 'issue.totalOfferShares', 'issue.freshIssueShares', 'issue.ofsShares', 'issue.employeeReservationShares', 'issue.employeeDiscount', 'issue.faceValue', 'issue.priceBandLow', 'issue.priceBandHigh', 'issue.lotSize', 'issue.sizeAtFloor', 'issue.sizeAtCap', 'issue.underwriting', 'issue.anchorBidDate', 'issue.openDate', 'issue.closeDate', 'issue.qibPortionPct', 'issue.niiPortionPct', 'issue.retailPortionPct', 'issue.brlms', 'issue.registrar'],
    metrics: ['offerSizeAtCap', 'offerSizeAtFloor', 'offerToPostIssue'], tables: ['selling-shareholders', 'underwriters'], narrative: true,
  },
  objects: { id: 'objects', title: 'Objects of the offer', required: true, facts: ['objects.summary'], metrics: [], tables: ['fresh-issue-use'], narrative: false },
  capital: { id: 'capital', title: 'Capital structure and shareholding', required: true, facts: ['cap.preIssueShares', 'cap.postIssueShares', 'cap.promoterPreShares', 'cap.promoterPrePct', 'cap.promoterOfsShares', 'cap.promoterPostPct', 'cap.nonPublicOtherShares'], metrics: ['promoterPostShares', 'promoterPostPct', 'publicFloatPost', 'offerToPostIssue'], tables: [], narrative: true },
  financials: { id: 'financials', title: 'Financial performance', required: true, facts: [], metrics: ['revenueCagr', 'patCagr'], tables: ['financial-summary'], narrative: true },
  balance: { id: 'balance', title: 'Balance sheet, cash flow and working capital', required: true, facts: [], metrics: [], tables: ['balance-summary'], narrative: true },
  kpis: { id: 'kpis', title: 'Reported KPIs against recalculation', required: true, facts: [], metrics: [], tables: ['kpi-reconciliation'], narrative: false },
  valuation: { id: 'valuation', title: 'Valuation and peer comparison', required: true, facts: ['val.peAtFloor', 'val.peAtCap', 'val.peerPeAvg', 'val.peerPeHigh', 'val.peerPeLow', 'val.ronwWeighted', 'val.mcapAtCap'], metrics: ['peAtCap', 'peAtFloor', 'pbAtCap', 'psAtCap', 'evEbitdaAtCap', 'pePremiumToPeers', 'peerPeAvgComputed', 'mcapAtCap'], tables: ['peers'], narrative: true },
  anchor: { id: 'anchor', title: 'Anchor book', required: true, facts: ['anchor.date', 'anchor.price', 'anchor.shares', 'anchor.amount', 'anchor.investorCount', 'anchor.mfShares', 'anchor.mfPct', 'anchor.mfCount', 'anchor.insurancePct', 'anchor.lockIn50End', 'anchor.lockInRestEnd'], metrics: ['anchorAmount', 'anchorMfPct', 'anchorShareOfQib'], tables: ['anchor-top'], narrative: true },
  market: { id: 'market', title: 'Market information', required: false, facts: ['mkt.subscriptionOverall', 'mkt.subscriptionQib', 'mkt.subscriptionNii', 'mkt.subscriptionRetail', 'mkt.gmp', 'mkt.listingDate', 'mkt.listingPriceNse', 'mkt.cmp', 'mkt.marketCap', 'mkt.week52High', 'mkt.week52Low'], metrics: ['listingGainPct', 'returnToCmpPct', 'freeFloatMcapRatio'], tables: [], narrative: true },
  risks: { id: 'risks', title: 'Key risks', required: true, facts: ['risk.contingentLiabilities', 'risk.contingentTable', 'risk.litigation', 'risk.litigationSummary', 'risk.materialityThreshold'], metrics: [], tables: ['red-flags', 'top-risks', 'contingent-liabilities', 'litigation-summary'], narrative: true },
  // the bank's classification of the issuer is a name from its own exposure book: shown here, where no model drafts
  policy: { id: 'policy', title: 'Investment Policy compliance', required: true, facts: ['pol.version', 'pol.effectiveDate', 'issuer.industry'], metrics: [], tables: ['policy-checks', 'utilisation'], narrative: true },
  deviations: { id: 'deviations', title: 'Deviations from the Investment Policy', required: true, facts: [], metrics: [], tables: ['deviations'], narrative: false },
  allotment: { id: 'allotment', title: 'Expected allotment', required: true, facts: [], metrics: ['proposedShares', 'proposedInvestment'], tables: ['expected-allotment'], narrative: false },
  exceptions: { id: 'exceptions', title: 'Exceptions and open items', required: true, facts: [], metrics: [], tables: ['exceptions'], narrative: false },
  // the figures of the proposal and what stands in its way; the recommendation itself is written by the analyst
  recommendation: { id: 'recommendation', title: 'Analyst recommendation', required: true, facts: [], metrics: ['proposedInvestment', 'proposedShares', 'bidPrice', 'bankHoldingPct'], tables: ['proposal-parameters', 'decision-points'], narrative: false },
  sources: { id: 'sources', title: 'Sources and data lineage', required: true, facts: [], metrics: [], tables: ['sources'], narrative: false },
} satisfies Record<string, SectionSpec>;

export const TEMPLATES: NoteTemplate[] = [
  {
    id: 'ic-note-mainboard',
    name: 'IC note - Mainboard IPO',
    board: 'MAINBOARD',
    version: '1.0',
    sections: [common.summary, common.issuer, common.industry, common.strengths, common.management, common.rating, common.issue, common.objects, common.capital, common.financials, common.balance, common.kpis, common.valuation, common.anchor, common.market, common.risks, common.policy, common.deviations, common.allotment, common.exceptions, common.recommendation, common.sources],
  },
  {
    id: 'ic-note-sme',
    name: 'IC note - SME IPO',
    board: 'SME',
    version: '1.0',
    sections: [
      common.summary,
      common.issuer,
      common.industry,
      common.strengths,
      common.management,
      { ...common.rating, required: false },
      { ...common.issue, facts: [...common.issue.facts, 'issue.marketMaker', 'issue.marketMakerShares'] },
      common.objects,
      common.capital,
      common.financials,
      common.balance,
      common.kpis,
      common.valuation,
      { ...common.anchor, required: false },
      common.market,
      common.risks,
      common.policy,
      common.deviations,
      common.allotment,
      common.exceptions,
      common.recommendation,
      common.sources,
    ],
  },
];

export function templateFor(board: Board): NoteTemplate {
  return TEMPLATES.find((t) => t.board === board) ?? TEMPLATES[0];
}

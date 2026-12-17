// Made-up policies kept apart: written before the reader was changed, scored once before and once
// after. The reader is never changed for a miss found here.
import type { BenchPolicy } from './dev';
export const LOCKED: BenchPolicy[] = [
  { name: 'L1 table, norms beside criteria',
    pages: [[
      'Example Bank B: Norms for IPO Participation', 'Version No. 4.6\tDate of effect: 01-Oct-2026', 'Criteria\tNorm',
      'External rating (long term)\tBBB+ and above, Stable', 'Minimum market capitalisation post listing\tRs. 1,850 Cr.', 'Net profit\tPositive in past 3 financial years',
      'Public shareholding post issue\tAt least 18%', "Bank's shareholding post issue\tNot above 0.8%", 'Cap per industry / business group\tRs. 65 Cr.', 'Cap per issuer\tRs. 28 Cr.',
      'Yearly cap for IPOs\tRs. 350 Cr.', 'Exit trigger\t9% decline from purchase price', 'Direct CME\t17% of net worth', 'Aggregate CME\t33% of net worth']],
    want: { 'pol.version': '4.6', 'pol.effectiveDate': '2026-10-01', 'pol.minRating': 'BBB+', 'pol.minOutlook': 'Stable', 'pol.minMcap': 1850, 'pol.profitYears': 3, 'pol.minFreeFloat': 18, 'pol.maxBankHolding': 0.8, 'pol.maxIndustryGroup': 65, 'pol.maxIssuer': 28, 'pol.annualLimit': 350, 'pol.stopLossPct': 9, 'pol.cmeDirectPct': 17, 'pol.cmeAggregatePct': 33 } },
  { name: 'L2 other asset classes after the IPO part',
    pages: [[
      'INVESTMENT AND TRADING POLICY', 'Version 8.2, in force since 1 July 2026', 'Part A - Equity IPOs',
      'A1 An issuer qualifies when its long-term rating is A- or higher and the rating outlook is stable.', 'A2 It qualifies when its post-issue market value is Rs. 2,200 crore or higher.',
      'A3 It has to show a net profit for the last three years.', 'A4 Promoters apart, shareholders have to own no less than 14% after the issue.',
      "A5 After allotment the Bank's share of the issuer's capital has to stay under 1.2%.", 'A6 Not more than Rs. 75 crore may be placed in any industry, or in any group.',
      'A7 Not more than Rs. 32 crore may be placed with any issuer.', 'A8 If the price falls 4% under cost, the shares have to be sold.'],
      ['Part B - Mutual funds', 'B1 Schemes rated below AA are not permitted. Investment in one scheme is limited to Rs. 150 crore.', 'B2 A stop loss of 1% applies to debt schemes.',
      'Part C - Government securities', 'C1 The trading book is limited to Rs. 5,000 crore. The stop loss is 0.5% of face value.', 'C2 Holdings above 10% of an issue need approval.']],
    want: { 'pol.version': '8.2', 'pol.effectiveDate': '2026-07-01', 'pol.minRating': 'A-', 'pol.minOutlook': 'Stable', 'pol.minMcap': 2200, 'pol.profitYears': 3, 'pol.minFreeFloat': 14, 'pol.maxBankHolding': 1.2, 'pol.maxIndustryGroup': 75, 'pol.maxIssuer': 32, 'pol.stopLossPct': 4 } },
  { name: 'L3 new-age company relaxation, limits by board',
    pages: [[
      'Policy on subscription to IPOs', 'Version 2.0 | Effective date 5 May 2026', '1. Rating: BBB / Stable or above.', '2. Market cap post issue: Rs 1,100 Crs (Mainboard).',
      '3. Profitability: 3 out of 3 preceding years. New-age technology companies: minimum 2 years.', '4. Free float after issue: minimum 11%.', '5. Equity holding by the Bank: maximum 1% of post issue shares.',
      '6. Allotment to one industry / group: maximum Rs 52 Crs.', '7. Single scrip: maximum Rs 26 Crs.', '8. Stop loss: 10% of issue price.', '9. Overall IPO budget for the year: Rs 420 Crs.']],
    want: { 'pol.version': '2.0', 'pol.effectiveDate': '2026-05-05', 'pol.minRating': 'BBB', 'pol.minOutlook': 'Stable', 'pol.minMcap': 1100, 'pol.profitYears': 3, 'pol.minFreeFloat': 11, 'pol.maxBankHolding': 1, 'pol.maxIndustryGroup': 52, 'pol.maxIssuer': 26, 'pol.stopLossPct': 10, 'pol.annualLimit': 420 } },
  { name: 'L4 wrapped three-column table, shares of net worth',
    pages: [[
      'Board approved Investment Policy', 'Version\t6.1', 'Effective\t20 June 2026', 'No.\tItem\tRule',
      '1\tLong term rating\tAt least A-, outlook', '\tof the issuer\tStable', '2\tMarket value of the issuer\tAbove Rs. 1,300 crore', '\tafter the issue', '3\tProfits\tEach of the preceding', '\t\t3 years',
      '4\tFree float\tNo less than 16% of', '\t\tpost-issue capital', '5\tHolding by the Bank\tNo more than 0.7% of', '\t\tthe issuer', '6\tLoss limit\tExit at 6.5% below', '\t\tacquisition cost',
      'Limits on exposure', 'Any single issuer\t8% of net worth', 'All IPOs taken together\t12% of net worth', 'Capital market - direct\t19% of net worth', 'Capital market - aggregate\t38% of net worth']],
    want: { 'pol.version': '6.1', 'pol.effectiveDate': '2026-06-20', 'pol.minRating': 'A-', 'pol.minOutlook': 'Stable', 'pol.minMcap': 1300, 'pol.profitYears': 3, 'pol.minFreeFloat': 16, 'pol.maxBankHolding': 0.7, 'pol.stopLossPct': 6.5, 'pol.cmeDirectPct': 19, 'pol.cmeAggregatePct': 38 },
    none: ['pol.maxIssuer', 'pol.annualLimit', 'pol.ipoSubLimit', 'pol.maxIndustryGroup'] },
  { name: 'L5 scan noise',
    pages: [[
      'EQUlTY lPO POLICY', 'Versi0n 3.5 Effective date : 1 August 2026', '(a) Long term ratlng of lssuer : minimum A - , outlook Stab1e', '(b) Market capitalisation after issue : at least Rs . 2 ,750 crore',
      '(c) Profit after tax in last 3 years', '(d) Minimum free float : 13 % of post issue capital', "(e) Bank 's holding : below 0.6 % of post issue capital", '(f) lndustry / group limit : Rs . 48 crore', '(g) lssuer limit : Rs . 24 crore', '(h) Stop loss at 5.5 % below acquisition price']],
    want: { 'pol.version': '3.5', 'pol.effectiveDate': '2026-08-01', 'pol.minRating': 'A-', 'pol.minOutlook': 'Stable', 'pol.minMcap': 2750, 'pol.profitYears': 3, 'pol.minFreeFloat': 13, 'pol.maxBankHolding': 0.6, 'pol.maxIndustryGroup': 48, 'pol.maxIssuer': 24, 'pol.stopLossPct': 5.5 } },
  { name: 'L6 figures in words',
    pages: [[
      'Guidelines on Primary Market Investments', 'Fourth edition (version 4.0), operative from 1 January 2026', 'a) Ratings of BBB+ with a stable outlook, or better, are acceptable.',
      'b) The market capitalisation, counted after the issue, has to reach Rupees Two Thousand Four Hundred Crore (Rs. 2,400 crore).', 'c) The issuer has to have been profitable in each of the previous three years.',
      'd) Fifteen per cent (15%) of the capital, at the least, has to be in public hands after the issue.', "e) Two per cent of the issuer's post-issue capital is the most the Bank may hold.",
      'f) Rs. 90 crore is the most the Bank may invest in one industry or one group.', 'g) Rs. 35 crore is the most the Bank may invest in one issuer.', 'h) A fall of eight per cent from the acquisition price requires the shares to be sold.']],
    want: { 'pol.version': '4.0', 'pol.effectiveDate': '2026-01-01', 'pol.minRating': 'BBB+', 'pol.minOutlook': 'Stable', 'pol.minMcap': 2400, 'pol.profitYears': 3, 'pol.minFreeFloat': 15, 'pol.maxBankHolding': 2, 'pol.maxIndustryGroup': 90, 'pol.maxIssuer': 35, 'pol.stopLossPct': 8 } },
];

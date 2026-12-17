// Made-up policies used while improving the policy reader. No bank's wording or figures.
// '\t' separates the cells of a table row. Amounts are in crore. `none`: the policy states no
// rupee amount for it, so reading any value is wrong.
export interface BenchPolicy { name: string; pages: string[][]; want: Record<string, string | number>; none?: string[] }
export const DEV: BenchPolicy[] = [
  { name: 'D1 two-column table, no clause numbers',
    pages: [[
      'Meridian Example Bank', 'Equity Investment Policy', 'Version: 3.2\tEffective date: 01.07.2026',
      'Eligibility for investment in IPOs', 'Parameter\tPolicy guideline',
      'Long term rating of issuer\tMinimum "BBB" with stable outlook', 'Market cap after the issue\tMinimum Rs. 1,200 crs',
      'Profitability\tProfit making in last 3 years', 'Free float\tMinimum 15% of post issue capital',
      "Bank's holding of equity shares\tMaximum 2% of post issue capital", 'Maximum allotment per industry / group\tRs 35 crores',
      'Stop loss\t8% below issue price', 'Exposure limits', 'Particulars\tLimit', 'Single company\tRs 30 crores',
      'Total IPO investment in a year\tRs 450 crores', 'Direct capital market exposure\t18% of net worth', 'Total capital market exposure\t35% of net worth']],
    want: { 'pol.version': '3.2', 'pol.effectiveDate': '2026-07-01', 'pol.minRating': 'BBB', 'pol.minOutlook': 'Stable', 'pol.minMcap': 1200, 'pol.profitYears': 3, 'pol.minFreeFloat': 15, 'pol.maxBankHolding': 2, 'pol.maxIndustryGroup': 35, 'pol.stopLossPct': 8, 'pol.maxIssuer': 30, 'pol.annualLimit': 450, 'pol.cmeDirectPct': 18, 'pol.cmeAggregatePct': 35 } },
  { name: 'D2 wide treasury policy, bonds and secondary market before IPOs',
    pages: [[
      'TREASURY INVESTMENT POLICY', 'This policy (version 5.1) was approved by the Board on 12 May 2026 and comes into force on 1 June 2026.',
      '1. Corporate bonds', '1.1 The Bank shall invest only in bonds rated AA- or better with a positive outlook.',
      '1.2 Investment in the bonds of any one issuer shall not exceed Rs. 100 crore.', '1.3 A stop loss of 2% shall apply to bonds held for trading.',
      '2. Secondary market equity', '2.1 Shares shall be bought only of companies with a market capitalisation above Rs. 20,000 crore.',
      '2.2 The stop loss on secondary market shares is 10% of the purchase price.'],
      ['3. Initial public offers', '3.1 The issuer should carry an external credit rating of BBB+ or above and the outlook should be stable.',
      '3.2 The market capitalisation of the issuer after the issue should be at least Rs. 2,500 crore.', '3.3 The issuer should have reported net profit for each of the past three financial years.',
      '3.4 At least 20% of the post-issue share capital should be held by the public.', "3.5 The Bank's stake should remain below 0.5% of the issuer's post-issue share capital.",
      '3.6 Allotments in one industry or one business group should not cross Rs. 60 crore.', '3.7 The position shall be sold when the market price drops 6% below the price at which the shares were allotted.',
      '3.8 Investment in a single IPO issuer should not cross Rs. 45 crore.', '3.9 All IPO investments of a financial year together should not cross Rs. 700 crore.']],
    want: { 'pol.version': '5.1', 'pol.effectiveDate': '2026-06-01', 'pol.minRating': 'BBB+', 'pol.minOutlook': 'Stable', 'pol.minMcap': 2500, 'pol.profitYears': 3, 'pol.minFreeFloat': 20, 'pol.maxBankHolding': 0.5, 'pol.maxIndustryGroup': 60, 'pol.stopLossPct': 6, 'pol.maxIssuer': 45, 'pol.annualLimit': 700 } },
  { name: 'D3 technology exception, SME beside mainboard',
    pages: [[
      'IPO INVESTMENT GUIDELINES', 'Version 1.4\tw.e.f. 15/08/2026', 'A. Eligibility',
      '(i) Issuer rating: investment grade, minimum A- / Stable.', '(ii) Post issue market cap: not below Rs 900 Cr for mainboard issues.',
      '(iii) Track record: profits in the last 4 years. For technology-led companies, profits in at least 2 years.',
      '(iv) Post issue free float: 25% or more.', '(v) Shareholding of the Bank: up to 1.5% of the post issue equity.',
      'B. Limits', '(i) Per industry and per group: Rs 80 Cr.', '(ii) Per issuer: Rs 55 Cr.', '(iii) IPO investments in the year: Rs 600 Cr.',
      'C. Exit', 'Shares shall be sold if the loss reaches 12% of cost.']],
    want: { 'pol.version': '1.4', 'pol.effectiveDate': '2026-08-15', 'pol.minRating': 'A-', 'pol.minOutlook': 'Stable', 'pol.minMcap': 900, 'pol.profitYears': 4, 'pol.minFreeFloat': 25, 'pol.maxBankHolding': 1.5, 'pol.maxIndustryGroup': 80, 'pol.maxIssuer': 55, 'pol.annualLimit': 600, 'pol.stopLossPct': 12 } },
  { name: 'D4 limits as a share of net worth, table rows over two lines',
    pages: [[
      'Investment Policy 2026-27', 'Policy version\t7.0', 'Applicable from\t1st April, 2026', 'Sr.\tCriteria\tRequirement',
      '1\tCredit rating of the issuer\tNot lower than BBB-', '\t\twith Stable outlook', '2\tPost-issue market\tRs. 1,600 crore and above', '\tcapitalisation',
      '3\tProfit record\tNet profit in each of the', '\t\tlast 3 financial years', '4\tPublic float after the issue\tNot less than 12.5%',
      "5\tBank's stake in the issuer\tNot more than 0.9% of", '\t\tpost-issue capital', '6\tStop loss trigger\t7% fall from cost',
      'Exposure', 'Single scrip exposure\t10% of net worth', 'Mainboard IPO exposure\t15% of net worth', 'Direct exposure to capital market\t20% of net worth', 'Overall exposure to capital market\t40% of net worth']],
    want: { 'pol.version': '7.0', 'pol.effectiveDate': '2026-04-01', 'pol.minRating': 'BBB-', 'pol.minOutlook': 'Stable', 'pol.minMcap': 1600, 'pol.profitYears': 3, 'pol.minFreeFloat': 12.5, 'pol.maxBankHolding': 0.9, 'pol.stopLossPct': 7, 'pol.cmeDirectPct': 20, 'pol.cmeAggregatePct': 40 },
    none: ['pol.maxIssuer', 'pol.annualLimit', 'pol.ipoSubLimit', 'pol.maxIndustryGroup'] },
  { name: 'D5 scan noise',
    pages: [[
      'lNVESTMENT POLlCY (EQUITY)', 'Verslon 2.3 Effectlve from 10 September 2026', '4.1 lssuer ratlng shall be minimum BBB - with stab1e outlook .',
      '4.2 Post issue market capitalisation : minimum Rs . 1 ,400 crore', '4.3 lssuer shall be profitable for last 3 ( three ) years',
      '4.4 Free float post issue : minimum 10 %', '4.5 Bank shall hold less than 1 % of post issue paid up capital',
      '4.6 Allotment in one industry / group : maximum Rs . 45 crore', '4.7 Stop-loss : 5 % from acquisition price', '4.8 One issuer : maximum Rs . 22 crore']],
    want: { 'pol.version': '2.3', 'pol.effectiveDate': '2026-09-10', 'pol.minRating': 'BBB-', 'pol.minOutlook': 'Stable', 'pol.minMcap': 1400, 'pol.profitYears': 3, 'pol.minFreeFloat': 10, 'pol.maxBankHolding': 1, 'pol.maxIndustryGroup': 45, 'pol.stopLossPct': 5, 'pol.maxIssuer': 22 } },
  { name: 'D6 figures in words',
    pages: [[
      'Policy for Investment in Public Issues', 'Ver. 9 | Reviewed on 3 March 2026 | Effective 1 April 2026',
      'I. The issuer must have a long term rating of not less than A with outlook Stable or better.',
      'II. Post-issue market capitalisation must not be less than Rupees Three Thousand Crore (Rs. 3,000 crore).',
      'III. The issuer must have earned profits during the immediately preceding five years.', 'IV. Non-promoter holding after the issue must be ten per cent (10%) or higher.',
      'V. The Bank must not hold more than one per cent of the post-issue paid-up capital of the issuer.',
      'VI. Investments in issuers of one industry, or of one group, are restricted to Rs. 70 crore.', 'VII. Investment in one issue is restricted to Rs. 40 crore.',
      'VIII. Investments in public issues during a financial year are restricted to Rs. 500 crore.', 'IX. A holding must be liquidated once it has lost five per cent of its acquisition value.']],
    want: { 'pol.version': '9', 'pol.effectiveDate': '2026-04-01', 'pol.minRating': 'A', 'pol.minOutlook': 'Stable', 'pol.minMcap': 3000, 'pol.profitYears': 5, 'pol.minFreeFloat': 10, 'pol.maxBankHolding': 1, 'pol.maxIndustryGroup': 70, 'pol.maxIssuer': 40, 'pol.annualLimit': 500, 'pol.stopLossPct': 5 } },
];
